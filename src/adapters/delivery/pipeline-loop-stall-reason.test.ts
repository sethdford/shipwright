import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SubprocessPipelineLoopRunner } from "./pipeline-loop-runner";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

const STALL =
  "… still running after 10 min; waiting on 1 child process(es) or agent call(s):\n" +
  "  pid 4242 claude --print\n" +
  "  last to finish: claude --print\n";

async function failureMessage(stdout: string, stderr: string, exitCode = 1): Promise<string> {
  env = await createTestEnv();
  const repoDir = join(env.root, "agent", "repo");
  mkdirSync(repoDir, { recursive: true });
  const run = async () => ({ exitCode, stdout, stderr, timedOut: false });
  const runner = new SubprocessPipelineLoopRunner({ run }, { PATH: "/usr/bin" });
  const res = await runner.runBuildLoop({
    repoDir,
    goal: "g",
    testCmd: "",
    maxIterations: 3,
    model: "sonnet",
    local: true,
  });
  if (res.ok) throw new Error("expected a failure");
  return res.error.message;
}

describe("build stage failure reason ignores the stall report", () => {
  test("AC-1: a non-zero exit with only a stall report on stderr does not name it as the reason", async () => {
    const msg = await failureMessage("▸ Iteration 1/3\n▸ Iteration 2/3\n", STALL);
    expect(msg).not.toContain("still running after");
    expect(msg).not.toContain("waiting on");
    expect(msg).not.toContain("pid 4242");
  });

  test("AC-2: with nothing else printed, the reason names the exit code and what a person does", async () => {
    const a = await failureMessage("", STALL, 1);
    const b = await failureMessage("", STALL + STALL, 137);
    expect(a).not.toContain("still running after");
    expect(a).toContain("exited with code 1");
    expect(a).toMatch(/re-?run|read the/i);
    expect(b).toContain("exited with code 137");
    expect(b).not.toContain("still running after");
  });

  test("AC-3: the last stdout line is quoted when the loop gave no stop line", async () => {
    const msg = await failureMessage("▸ Iteration 2/3\nrunning tests\n", STALL);
    expect(msg).toContain("running tests");
    expect(msg).not.toContain("still running after");
  });

  test("AC-4: a real error after the stall report is the reason", async () => {
    const msg = await failureMessage(
      "▸ Iteration 1/3\n",
      `${STALL}TypeError: boom is not a function\n`,
    );
    expect(msg).toContain("TypeError: boom is not a function");
    expect(msg).not.toContain("still running after");
  });

  test("AC-5: a '✗' line still wins over the stall report", async () => {
    const msg = await failureMessage("✗ Loop stopped: tests never passed\n", STALL);
    expect(msg).toBe("Loop stopped: tests never passed");
  });
});
