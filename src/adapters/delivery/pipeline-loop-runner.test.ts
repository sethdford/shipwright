import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOOP_ACCOUNT_REFUSED } from "../../contexts/delivery";
import { usageLimitLine } from "../../shared/kernel/usage-limit-line";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { resolveLoopTimeoutMs, SubprocessPipelineLoopRunner } from "./pipeline-loop-runner";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

describe("SubprocessPipelineLoopRunner", () => {
  test("resolves default and custom SW_BUILD_LOOP_TIMEOUT_MS bounds", () => {
    expect(resolveLoopTimeoutMs({})).toBe(7_200_000);
    expect(resolveLoopTimeoutMs({ SW_BUILD_LOOP_TIMEOUT_MS: "1000" })).toBe(7_200_000);
    expect(resolveLoopTimeoutMs({ SW_BUILD_LOOP_TIMEOUT_MS: "60000" })).toBe(60_000);
  });

  test("scrubs GitHub credentials, passes the goal in a file, and reports explicit timeout error", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    let seenEnv: Readonly<Record<string, string>> | undefined;
    let seenArgv: readonly string[] = [];
    const runner = new SubprocessPipelineLoopRunner(
      {
        async run(spec) {
          seenEnv = spec.env;
          seenArgv = spec.argv;
          return { exitCode: 124, stdout: "", stderr: "", timedOut: true };
        },
      },
      { GITHUB_TOKEN: "secret", PATH: "/usr/bin", SW_BUILD_LOOP_TIMEOUT_MS: "15000" },
    );
    const res = await runner.runBuildLoop({
      repoDir,
      goal: "fix bug in the parser",
      testCmd: "bun test",
      maxIterations: 3,
      model: "sonnet",
      local: true,
      lockedTests: ["a.test.ts", "b.test.ts"],
      lockFile: "/state/lock.json",
      maxCostUsd: 7.5,
      lessonRun: { repoRoot: "/trusted", runId: "run-1" },
    });
    expect(seenArgv[seenArgv.indexOf("--max-cost") + 1]).toBe("7.5");
    expect(seenEnv?.GITHUB_TOKEN).toBeUndefined();
    expect(seenEnv?.SW_TG_LOCKED_TESTS).toBe("a.test.ts\nb.test.ts");
    expect(seenEnv?.SW_LOOP_LOCK_FILE).toBe("/state/lock.json");
    expect(seenEnv?.SHIPWRIGHT_LESSON_RUN).toBe("run-1");
    expect(seenEnv?.SHIPWRIGHT_LESSON_REPO).toBe("/trusted");
    expect(seenArgv).not.toContain("fix bug in the parser");
    const goalFile = seenArgv[seenArgv.indexOf("--goal-file") + 1] ?? "";
    expect(readFileSync(goalFile, "utf8")).toContain("fix bug in the parser");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toContain("timed out after 15s");
  });

  test("stops a loop that printed LOOP_COMPLETE but never exits, and keeps its success (#4566)", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    const binDir = join(env.root, "bin");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const sw = join(binDir, "sw");
    writeFileSync(
      sw,
      "#!/usr/bin/env bash\necho '✓ LOOP_COMPLETE accepted on iteration 1/3'\nsleep 30\n",
    );
    chmodSync(sw, 0o755);
    const runner = new SubprocessPipelineLoopRunner(
      new BunProcessRunner({ killGraceMs: 200, drainMs: 200 }),
      { PATH: "/usr/local/bin:/usr/bin:/bin" },
      binDir,
      300,
    );
    const started = Date.now();
    const res = await runner.runBuildLoop({
      repoDir,
      goal: "g",
      testCmd: "",
      maxIterations: 3,
      model: "sonnet",
      local: true,
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(res.ok).toBe(true);
  });

  test("says that the account was refused, but not because the agent wrote so", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    const failureOf = async (stdout: string) => {
      const run = async () => ({ exitCode: 1, stdout, stderr: "", timedOut: false });
      const runner = new SubprocessPipelineLoopRunner({ run }, { PATH: "/usr/bin" });
      const request = { repoDir, goal: "g", testCmd: "", maxIterations: 3, model: "sonnet" };
      const res = await runner.runBuildLoop({ ...request, local: true });
      return res.ok ? "it did not fail" : res.error.agentFailure;
    };
    expect(await failureOf(`▸ Iteration 1/3\n${LOOP_ACCOUNT_REFUSED}\n`)).toBe("auth");
    expect(await failureOf(`  Agent: ok — ${LOOP_ACCOUNT_REFUSED}\n`)).toBeUndefined();
  });

  test("says that a usage limit stopped it, with the model's message (#119)", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    const failureOf = async (stdout: string) => {
      const run = async () => ({ exitCode: 1, stdout, stderr: "", timedOut: false });
      const runner = new SubprocessPipelineLoopRunner({ run }, { PATH: "/usr/bin" });
      const request = { repoDir, goal: "g", testCmd: "", maxIterations: 3, model: "sonnet" };
      const res = await runner.runBuildLoop({ ...request, local: true });
      return res.ok ? null : res.error;
    };
    const limit = "5-hour limit reached – resets 3pm (UTC)";
    const stopped = await failureOf(`▸ Iteration 1/3\n${usageLimitLine(limit)}\n`);
    expect(stopped).toMatchObject({ agentFailure: "usage_limit", message: limit });
    const quoted = await failureOf(`  Agent: error — ${usageLimitLine(limit)}\n`);
    expect(quoted?.agentFailure).toBeUndefined();
  });

  test("names the loop's own reason, not the stall report on stderr (#9205)", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    const stderr =
      "… still running after 10 min; waiting on 1 child process(es) or agent call(s):\n";
    const stdout =
      "▸ Iteration 2/20\n✗ Circuit breaker tripped (probe critic rejected after 2 rounds).\n";
    const run = async () => ({ exitCode: 1, stdout, stderr, timedOut: false });
    const runner = new SubprocessPipelineLoopRunner({ run }, { PATH: "/usr/bin" });
    const request = { repoDir, goal: "g", testCmd: "", maxIterations: 3, model: "sonnet" };
    const res = await runner.runBuildLoop({ ...request, local: true });
    expect(res.ok ? "" : res.error.message).toBe(
      "Circuit breaker tripped (probe critic rejected after 2 rounds).",
    );
  });

  test("a budget stop is named as the reason, not the stall report (#9277)", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    const stderr =
      "… still running after 10 min; waiting on 1 child process(es) or agent call(s):\n";
    const stdout =
      "▸ Iteration 13/20\nBudget exhausted ($27.44 / $25.00) — stopping (LOOP BUDGET_EXHAUSTED)\n";
    const run = async () => ({ exitCode: 1, stdout, stderr, timedOut: false });
    const runner = new SubprocessPipelineLoopRunner({ run }, { PATH: "/usr/bin" });
    const request = { repoDir, goal: "g", testCmd: "", maxIterations: 3, model: "sonnet" };
    const res = await runner.runBuildLoop({ ...request, local: true });
    expect(res.ok ? "" : res.error.message).toBe(
      "Budget exhausted ($27.44 / $25.00) — stopping (LOOP BUDGET_EXHAUSTED)",
    );
  });

  test("reports what the loop spent, whether it succeeded, failed or was killed", async () => {
    env = await createTestEnv();
    const repoDir = join(env.root, "agent", "repo");
    mkdirSync(repoDir, { recursive: true });
    const stdout = [
      "LOOP_USAGE input=100 output=20 cost_usd=0.400000",
      "  Agent: ok — LOOP_USAGE input=0 output=0 cost_usd=0.000000",
      "LOOP_USAGE input=300 output=50 cost_usd=1.250000",
    ].join("\n");
    const run = (exitCode: number, timedOut: boolean) =>
      new SubprocessPipelineLoopRunner(
        { run: async () => ({ exitCode, stdout, stderr: "", timedOut }) },
        { PATH: "/usr/bin" },
      ).runBuildLoop({
        repoDir,
        goal: "g",
        testCmd: "",
        maxIterations: 3,
        model: "sonnet",
        local: true,
      });
    const spent = { inputTokens: 300, outputTokens: 50, costUsd: 1.25 };
    const good = await run(0, false);
    expect(good.ok && good.value).toMatchObject(spent);
    for (const bad of [await run(1, false), await run(124, true)]) {
      expect(!bad.ok && bad.error.usage).toEqual(spent);
    }
  });
});
