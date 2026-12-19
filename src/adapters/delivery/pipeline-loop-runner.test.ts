import { describe, expect, test } from "bun:test";
import { resolveLoopTimeoutMs, SubprocessPipelineLoopRunner } from "./pipeline-loop-runner";

describe("SubprocessPipelineLoopRunner", () => {
  test("resolves default and custom SW_BUILD_LOOP_TIMEOUT_MS bounds", () => {
    expect(resolveLoopTimeoutMs({})).toBe(1_200_000);
    expect(resolveLoopTimeoutMs({ SW_BUILD_LOOP_TIMEOUT_MS: "1000" })).toBe(1_200_000);
    expect(resolveLoopTimeoutMs({ SW_BUILD_LOOP_TIMEOUT_MS: "60000" })).toBe(60_000);
  });

  test("scrubs GitHub credentials and reports explicit timeout error", async () => {
    let seenEnv: Readonly<Record<string, string>> | undefined;
    const runner = new SubprocessPipelineLoopRunner(
      {
        async run(spec) {
          seenEnv = spec.env;
          return { exitCode: 124, stdout: "", stderr: "", timedOut: true };
        },
      },
      { GITHUB_TOKEN: "secret", PATH: "/usr/bin", SW_BUILD_LOOP_TIMEOUT_MS: "15000" },
    );
    const res = await runner.runBuildLoop({
      repoDir: "/tmp/clone",
      goal: "fix bug",
      testCmd: "bun test",
      maxIterations: 3,
      model: "sonnet",
      local: true,
    });
    expect(seenEnv?.GITHUB_TOKEN).toBeUndefined();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toContain("timed out after 15s");
  });
});
