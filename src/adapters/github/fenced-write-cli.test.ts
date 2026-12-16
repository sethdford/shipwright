import { afterEach, expect, test } from "bun:test";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { parseBridgeArgs, runBridge } from "./fenced-write-cli";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

test("parseBridgeArgs parses gh-write and git-push modes and rejects invalid input", () => {
  const parsed = parseBridgeArgs(
    ["gh-write", "--key", "k1", "--timeout", "15", "--", "api", "repos/o/r/issues"],
    "/r",
  );
  expect(parsed).toEqual({
    mode: "gh-write",
    key: "k1",
    dir: "/r",
    timeoutMs: 15_000,
    readStdin: false,
    cmdArgs: ["api", "repos/o/r/issues"],
  });
  expect(parseBridgeArgs(["git-push", "--dir", "/repo", "--", "origin", "main"], "/r")).toEqual({
    mode: "git-push",
    key: undefined,
    dir: "/repo",
    timeoutMs: undefined,
    readStdin: false,
    cmdArgs: ["origin", "main"],
  });
  expect(typeof parseBridgeArgs(["bad"], "/r")).toBe("string");
  expect(typeof parseBridgeArgs(["gh-write"], "/r")).toBe("string");
});

test("runBridge executes gh writes under SQLite FenceToken + IdempotencyKey and deduplicates", async () => {
  env = createTestEnv();
  const runner = new FakeProcessRunner([
    { prefix: ["gh"], result: { exitCode: 0, stdout: "ok\n", stderr: "" } },
  ]);
  const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
  const argv = ["gh-write", "--key", "edit-42", "--", "issue", "edit", "42", "--add-label", "x"];
  const r1 = await runBridge(argv, { env: vars, runner });
  expect(r1).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
  const r2 = await runBridge(argv, { env: vars, runner });
  expect(r2).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
  expect(runner.calls).toHaveLength(1);
  expect(runner.calls[0]?.argv.join(" ")).toBe("gh issue edit 42 --add-label x");
});

test("runBridge forwards stdin for --input - and executes git-push with repo dir", async () => {
  env = createTestEnv();
  const runner = new FakeProcessRunner([
    { prefix: ["gh", "api"], result: { exitCode: 0, stdout: "123\n", stderr: "" } },
    { prefix: ["git", "-C", "/repo", "push"], result: { exitCode: 0, stdout: "", stderr: "" } },
  ]);
  const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
  const api = await runBridge(
    ["gh-write", "--", "api", "repos/o/r/check-runs", "-X", "POST", "--input", "-"],
    {
      env: vars,
      runner,
      stdinText: async () => '{"name":"ci"}',
    },
  );
  expect(api).toEqual({ exitCode: 0, stdout: "123\n", stderr: "" });
  expect(runner.calls[0]?.stdin).toBe('{"name":"ci"}');

  const push = await runBridge(["git-push", "--dir", "/repo", "--", "origin", "v1.0.0"], {
    env: vars,
    runner,
  });
  expect(push).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(runner.calls[1]?.argv).toEqual(["git", "-C", "/repo", "push", "origin", "v1.0.0"]);
});
