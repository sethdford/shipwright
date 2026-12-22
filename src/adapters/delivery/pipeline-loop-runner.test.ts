import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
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
    });
    expect(seenEnv?.GITHUB_TOKEN).toBeUndefined();
    expect(seenEnv?.SW_TG_LOCKED_TESTS).toBe("a.test.ts\nb.test.ts");
    expect(seenArgv).not.toContain("fix bug in the parser");
    const goalFile = seenArgv[seenArgv.indexOf("--goal-file") + 1] ?? "";
    expect(readFileSync(goalFile, "utf8")).toContain("fix bug in the parser");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toContain("timed out after 15s");
  });
});
