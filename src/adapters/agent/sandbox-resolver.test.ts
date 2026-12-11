import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { AgentRunner, TaskSpec } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { applySandboxEnvDefaults, createAgentRunner, parseSandboxEnv } from "./sandbox-resolver";

const TASK: TaskSpec = {
  prompt: "Review changes",
  cwd: "/tmp/worktree",
  model: "sonnet",
  effort: "medium",
  allowedTools: ["Read", "Glob"],
  maxTurns: 3,
  maxBudgetUsd: 1,
  timeoutMs: 30_000,
};

const CLAUDE_OK_STDOUT = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "all clear",
  num_turns: 1,
  session_id: "sess-sbx",
  total_cost_usd: 0.02,
  usage: { input_tokens: 100, output_tokens: 25 },
});

function recordingFallback(calls: string[]): AgentRunner {
  return {
    decide: async () => {
      calls.push("decide");
      return ok({
        value: { ok: true } as never,
        usage: { costUsd: 0.01, inputTokens: 10, outputTokens: 5, durationMs: 1 },
      });
    },
    runTask: async () => {
      calls.push("runTask");
      return ok({
        summary: "host-fallback",
        usage: { costUsd: 0.01, inputTokens: 10, outputTokens: 5, durationMs: 1 },
        turns: 1,
        sessionId: "host-1",
      });
    },
  };
}

describe("parseSandboxEnv & applySandboxEnvDefaults", () => {
  test("defaults to off with non-root uid/gid and parses container overrides", () => {
    const def = parseSandboxEnv({}, { defaultUid: 1234, defaultGid: 5678 });
    expect(def.mode).toBe("off");
    expect(def.strict).toBe(false);
    expect(def.uid).toBe(1234);
    expect(def.gid).toBe(5678);

    const parsed = parseSandboxEnv(
      {
        SW_AGENT_SANDBOX: "DOCKER",
        SW_AGENT_SANDBOX_STRICT: "1",
        SW_AGENT_SANDBOX_IMAGE: "ghcr.io/sethdford/shipwright-agent:v1",
        SW_AGENT_SANDBOX_UID: "2000",
        SW_AGENT_SANDBOX_GID: "2001",
        SW_AGENT_SANDBOX_MEMORY: "4g",
        SW_AGENT_SANDBOX_PIDS: "512",
      },
      { readOnlyWorkspace: true },
    );
    expect(parsed).toMatchObject({
      mode: "docker",
      strict: true,
      image: "ghcr.io/sethdford/shipwright-agent:v1",
      uid: 2000,
      gid: 2001,
      memoryLimit: "4g",
      pidsLimit: 512,
      readOnlyWorkspace: true,
    });
  });

  test("applySandboxEnvDefaults honors env precedence over daemon config defaults", () => {
    const merged = applySandboxEnvDefaults(
      { SW_AGENT_SANDBOX: "docker", PATH: "/usr/bin" },
      { mode: "bwrap", image: "ghcr.io/org/agent:latest", strict: true },
    );
    expect(merged.SW_AGENT_SANDBOX).toBe("docker");
    expect(merged.SW_AGENT_SANDBOX_IMAGE).toBe("ghcr.io/org/agent:latest");
    expect(merged.SW_AGENT_SANDBOX_STRICT).toBe("1");
  });
});

describe("createAgentRunner (ADR-0006 runtime wiring)", () => {
  test("returns fallback directly when SW_AGENT_SANDBOX is unset or off", async () => {
    const proc = new FakeProcessRunner([]);
    const fallbackCalls: string[] = [];
    const runner = createAgentRunner(proc, {}, { fallback: recordingFallback(fallbackCalls) });
    const res = await runner.runTask(TASK);
    expect(res.ok && res.value.summary).toBe("host-fallback");
    expect(fallbackCalls).toEqual(["runTask"]);
    expect(proc.calls).toHaveLength(0);
  });

  test("activates bwrap SandboxAgentRunner with read-only mount when probe succeeds", async () => {
    const proc = new FakeProcessRunner([
      {
        prefix: ["bwrap", "--ro-bind", "/", "/", "--unshare-all", "--", "true"],
        result: { exitCode: 0, stdout: "", stderr: "", timedOut: false },
      },
      {
        prefix: ["bwrap", "--die-with-parent"],
        result: { exitCode: 0, stdout: CLAUDE_OK_STDOUT, stderr: "", timedOut: false },
      },
    ]);
    const fallbackCalls: string[] = [];
    const warnings: string[] = [];
    const runner = createAgentRunner(
      proc,
      { SW_AGENT_SANDBOX: "bwrap", PATH: "/usr/bin", GH_TOKEN: "never-leak" },
      {
        readOnlyWorkspace: true,
        fallback: recordingFallback(fallbackCalls),
        onFallback: (r) => warnings.push(r),
      },
    );
    const res = await runner.runTask(TASK);
    expect(res.ok && res.value.summary).toBe("all clear");
    expect(fallbackCalls).toHaveLength(0);
    expect(warnings).toHaveLength(0);
    expect(proc.calls).toHaveLength(2);
    const runCall = proc.calls[1];
    expect(runCall?.argv.join(" ")).toContain("--ro-bind /tmp/worktree /tmp/worktree");
    expect(runCall?.argv.join(" ")).not.toContain("never-leak");
  });

  test("gracefully falls back to host runner with warning when bwrap probe fails", async () => {
    const proc = new FakeProcessRunner([
      {
        prefix: ["bwrap"],
        result: { exitCode: 1, stdout: "", stderr: "bwrap: unshare failed", timedOut: false },
      },
    ]);
    const fallbackCalls: string[] = [];
    const warnings: string[] = [];
    const runner = createAgentRunner(
      proc,
      { SW_AGENT_SANDBOX: "bwrap", PATH: "/usr/bin" },
      {
        fallback: recordingFallback(fallbackCalls),
        onFallback: (r) => warnings.push(r),
      },
    );
    const first = await runner.runTask(TASK);
    const second = await runner.decide({
      instructions: "Judge",
      data: "diff",
      schema: z.object({ ok: z.boolean() }),
      model: "sonnet",
      effort: "low",
      maxBudgetUsd: 0.5,
      timeoutMs: 10_000,
    });
    expect(first.ok && first.value.summary).toBe("host-fallback");
    expect(second.ok).toBe(true);
    expect(fallbackCalls).toEqual(["runTask", "decide"]);
    // Probe is cached after first resolution; warning emitted once.
    expect(proc.calls).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("falling back");
  });

  test("fails closed when SW_AGENT_SANDBOX_STRICT=1 and backend is unavailable", async () => {
    const proc = new FakeProcessRunner([
      {
        prefix: ["docker", "info"],
        result: { exitCode: 1, stdout: "", stderr: "Cannot connect to Docker", timedOut: false },
      },
    ]);
    const fallbackCalls: string[] = [];
    const runner = createAgentRunner(
      proc,
      {
        SW_AGENT_SANDBOX: "docker",
        SW_AGENT_SANDBOX_IMAGE: "ghcr.io/sethdford/shipwright-agent:latest",
        SW_AGENT_SANDBOX_STRICT: "1",
      },
      { fallback: recordingFallback(fallbackCalls) },
    );
    const res = await runner.runTask(TASK);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toContain("SW_AGENT_SANDBOX_STRICT=1");
    expect(fallbackCalls).toHaveLength(0);
  });

  test("auto mode falls through bwrap to docker when bwrap is unavailable and image is set", async () => {
    const proc = new FakeProcessRunner([
      {
        prefix: ["bwrap"],
        result: { exitCode: 127, stdout: "", stderr: "bwrap not found", timedOut: false },
      },
      {
        prefix: ["docker", "info"],
        result: { exitCode: 0, stdout: "Server Version: 27", stderr: "", timedOut: false },
      },
      {
        prefix: ["docker", "run"],
        result: { exitCode: 0, stdout: CLAUDE_OK_STDOUT, stderr: "", timedOut: false },
      },
    ]);
    const runner = createAgentRunner(
      proc,
      {
        SW_AGENT_SANDBOX: "auto",
        SW_AGENT_SANDBOX_IMAGE: "ghcr.io/sethdford/shipwright-agent:latest",
        PATH: "/usr/bin",
      },
      { readOnlyWorkspace: false },
    );
    const res = await runner.runTask(TASK);
    expect(res.ok && res.value.summary).toBe("all clear");
    expect(proc.calls[2]?.argv).toContain("--read-only");
    expect(proc.calls[2]?.argv.join(" ")).toContain("-v /tmp/worktree:/workspace:rw");
  });
});
