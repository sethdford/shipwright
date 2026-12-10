import { expect, test } from "bun:test";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { TestGateExecutor } from "./test-gate-executor";

test("runs argv through the test gate script in cwd with timeout", async () => {
  const runner = new FakeProcessRunner([
    {
      prefix: ["bash", "/sw/test-gate-exec.sh"],
      result: { exitCode: 0, stdout: "ok", stderr: "" },
    },
  ]);
  const res = await new TestGateExecutor(runner, "/sw/test-gate-exec.sh", "/repo").run(
    ["bun", "test", "a.test.ts"],
    5000,
  );
  expect(res).toEqual({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false });
  expect(runner.calls[0]).toEqual({
    argv: ["bash", "/sw/test-gate-exec.sh", "bun", "test", "a.test.ts"],
    cwd: "/repo",
    env: undefined,
    timeoutMs: 5000,
  });
});

test("forwards an isolated environment when provided", async () => {
  const runner = new FakeProcessRunner([
    { prefix: ["bash", "/sw/test-gate-exec.sh"], result: { exitCode: 0, stdout: "", stderr: "" } },
  ]);
  const env = { PATH: "/usr/bin:/bin", HOME: "/tmp/home", GIT_CONFIG_GLOBAL: "/dev/null" };
  await new TestGateExecutor(runner, "/sw/test-gate-exec.sh", "/repo", env).run(
    ["bun", "test"],
    1000,
  );
  expect(runner.calls[0]?.env).toEqual(env);
});
