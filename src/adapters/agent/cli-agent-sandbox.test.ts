import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { BUILDER_TOOLS } from "../../contexts/delivery";
import type { ProcessRequest, ProcessRunner, TaskSpec } from "../../shared/kernel/ports";
import { buildAgentRunner } from "./build-agent-runner";
import { buildCliAgent } from "./build-cli-agent";
import { CliAgentRunner } from "./cli-agent-runner";
import { modelApiDomains, type SrtSettings } from "./srt-sandbox";

const ENV = { PATH: "/usr/bin", HOME: "/home/dev", ANTHROPIC_API_KEY: "k", GH_TOKEN: "ghp" };
const TASK: TaskSpec = {
  prompt: "Do work",
  cwd: "/work/repo",
  model: "opus",
  effort: "high",
  allowedTools: ["Read"],
  maxTurns: 5,
  maxBudgetUsd: 1,
  timeoutMs: 10_000,
};

function recorder(gitConfig: (argv: readonly string[]) => string = () => "") {
  const calls: { req: ProcessRequest; srt: SrtSettings | null }[] = [];
  const runner: ProcessRunner = {
    run: async (req) => {
      calls.push({ req, srt: req.stdin ? JSON.parse(req.stdin) : null });
      if (req.argv[0] === "git") {
        return { exitCode: 0, stdout: gitConfig(req.argv), stderr: "", timedOut: false };
      }
      const stdout = JSON.stringify({ type: "result", result: "ok" });
      return { exitCode: 0, stdout, stderr: "", timedOut: false };
    },
  };
  return { calls, runner };
}

const policyOf = (argv: readonly string[] = []) =>
  JSON.parse(argv.find((a) => a.startsWith("--settings="))?.slice(11) ?? "null");

describe("agent policy for the loop and pipeline", () => {
  test("every call carries the Bash sandbox, hooks off and the deny list", async () => {
    const { calls, runner } = recorder();
    await buildCliAgent(ENV, runner).runTask(TASK);
    const policy = policyOf(calls[0]?.req.argv);
    expect(calls[0]?.req.argv[0]).toBe("claude");
    expect(policy.disableAllHooks).toBe(true);
    expect(policy.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [] },
    });
    expect(policy.sandbox.autoAllowBashIfSandboxed).toBe(false);
    expect(policy.permissions.deny).toContain("Bash(git push *)");
    // The policy must not widen a read-only call.
    expect(policy.permissions.allow).toBeUndefined();
  });

  test("a builder's Bash is held by the sandbox, and it commits as the user git knows", async () => {
    const { calls, runner } = recorder((argv) => (argv.at(-1) === "user.name" ? "Dana" : ""));
    const res = await buildCliAgent(ENV, runner).runTask({ ...TASK, allowedTools: BUILDER_TOOLS });
    expect(res.ok).toBe(true);
    const call = calls.find((c) => c.req.argv[0] === "claude")?.req;
    expect(policyOf(call?.argv).sandbox).toMatchObject({
      enabled: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
    });
    expect(call?.env).toMatchObject({
      GIT_AUTHOR_NAME: "Dana",
      GIT_COMMITTER_EMAIL: "shipwright@users.noreply.github.com",
    });
  });

  test("every call has a temporary folder of its own, gone when the call ends", async () => {
    const { calls, runner } = recorder();
    const agent = buildCliAgent(ENV, runner);
    await Promise.all([agent.runTask(TASK), agent.runTask(TASK)]);
    const folders = calls.map(({ req }) => req.env?.CLAUDE_CODE_TMPDIR ?? "");
    expect(new Set(folders).size).toBe(2);
    for (const folder of folders) {
      expect(folder).toMatch(/\/sw-agent-\w+$/);
      expect(existsSync(folder)).toBe(false);
    }
  });

  test("srt wraps the whole CLI: model API only, writes only to the workspace and Claude's state", async () => {
    const { calls, runner } = recorder();
    const agent = new CliAgentRunner(runner, ENV, { srt: true, platform: "linux" });
    expect((await agent.runTask(TASK)).ok).toBe(true);
    const call = calls[0];
    expect(call?.req.argv.slice(0, 5)).toEqual(["srt", "--settings", "/dev/stdin", "--", "claude"]);
    expect(call?.req.env?.GH_TOKEN).toBeUndefined();
    const scratch = call?.req.env?.TMPDIR ?? "";
    expect(call?.srt?.network.allowedDomains).toContain("api.anthropic.com");
    expect(call?.srt?.filesystem.allowWrite).toEqual([
      "/work/repo",
      scratch,
      "/home/dev/.claude",
      "/home/dev/.claude.json",
    ]);
    expect(call?.srt?.filesystem.denyWrite).toContain("/home/dev/.claude/settings.json");
    expect(policyOf(call?.req.argv).sandbox.enabled).toBe(true);
    expect(existsSync(scratch)).toBe(false);
  });

  test("on macOS, where sandboxes do not nest, srt alone holds Bash", async () => {
    const { calls, runner } = recorder();
    await new CliAgentRunner(runner, ENV, { srt: true, platform: "darwin" }).runTask(TASK);
    expect(policyOf(calls[0]?.req.argv).sandbox).toEqual({ enabled: false });
  });

  test("refuses a backend that has no network, and one that does not exist", () => {
    for (const backend of ["docker", "bwrap", "seccomp", "typo"]) {
      const env = { ...ENV, SHIPWRIGHT_SANDBOX_BACKEND: backend };
      expect(() => buildCliAgent(env, recorder().runner)).toThrow("Use srt");
    }
  });

  test("srt applies to every other agent call too", async () => {
    const { calls, runner } = recorder();
    await buildAgentRunner({ ...ENV, SHIPWRIGHT_SANDBOX_BACKEND: "srt" }, runner).runTask(TASK);
    expect(calls[0]?.req.argv[0]).toBe("srt");
  });

  test("a CLI or sandbox that never started is an error, not an empty answer", async () => {
    const stderr = "Error: sandbox required but unavailable";
    const runner: ProcessRunner = {
      run: async () => ({ exitCode: 1, stdout: "", stderr, timedOut: false }),
    };
    const res = await buildCliAgent(ENV, runner).runTask(TASK);
    expect(!res.ok && res.error.message).toBe(stderr);
  });

  test("the allowed host follows the configured provider", () => {
    const at = (env: Record<string, string>) => modelApiDomains(env as never);
    expect(at({ ANTHROPIC_BASE_URL: "https://gw.example.com:8443/v1" })).toEqual([
      "gw.example.com",
    ]);
    expect(at({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1" })[0]).toBe(
      "bedrock-runtime.eu-west-1.amazonaws.com",
    );
    expect(at({ CLAUDE_CODE_USE_VERTEX: "1" })).toEqual(["*.googleapis.com"]);
  });
});
