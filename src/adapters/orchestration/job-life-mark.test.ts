import { afterEach, expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { jobLifeMark } from "./job-life-mark";

const runner = new BunProcessRunner();
let env: TestEnv | undefined;
let job: Bun.Subprocess | undefined;
afterEach(() => {
  job?.kill("SIGKILL");
  env?.cleanup();
});

async function start() {
  env = createTestEnv();
  const worktree = env.root;
  const git = (...args: string[]) =>
    runner.run({ argv: ["git", ...args], cwd: worktree, timeoutMs: 20_000 });
  const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
  const file = join(worktree, "a.txt");
  writeFileSync(join(worktree, ".gitignore"), "*\n!a.txt\n");
  writeFileSync(file, "one\n");
  await git("init", "-q");
  await git("add", "a.txt");
  await git(...who, "commit", "-qm", "init");
  const running = Bun.spawn(["sleep", "60"]);
  job = running;
  const log = join(worktree, "run.log");
  const spawned = { issue: 7, title: "", pid: running.pid, worktree, branch: "b" };
  const mark = () => jobLifeMark(runner, { ...spawned, startedAt: "", startedEpochSec: 0 }, log);
  return { mark, file, log, running, commit: () => git(...who, "commit", "-qam", "more") };
}

test("differs after output, a change of a file and a commit, and only then", async () => {
  const { mark, file, log, commit } = await start();
  const seen = [await mark()];
  expect(await mark()).toBe(seen[0] ?? "");
  for (const act of [
    () => writeFileSync(log, "x"),
    () => writeFileSync(file, "two\n"),
    () => appendFileSync(file, "three\n"),
    commit,
  ]) {
    await act();
    seen.push(await mark());
  }
  expect(seen).not.toContain(null);
  expect(new Set(seen).size).toBe(seen.length);
});

test("a paused or a dead job has no mark", async () => {
  const { mark, running } = await start();
  running.kill("SIGSTOP");
  expect(await mark()).toBeNull();
  running.kill("SIGKILL");
  await running.exited;
  expect(await mark()).toBeNull();
});
