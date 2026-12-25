import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { daemonIssueLog, daemonPidFile, daemonRunDir, daemonWorktree } from "./daemon-worktree";

let env: TestEnv | null = null;
afterEach(() => env?.cleanup());

test("a new checkout has no hidden folder of ours in its path", () => {
  env = createTestEnv();
  const place = daemonWorktree(join(env.home, ".shipwright"), 7);
  expect(place).toBe(join(env.home, "shipwright-worktrees", "daemon-issue-7"));
});

test("a run that an older version left waiting is still found", () => {
  env = createTestEnv();
  const old = join(env.home, ".shipwright", "worktrees", "daemon-issue-7");
  mkdirSync(old, { recursive: true });
  expect(daemonWorktree(join(env.home, ".shipwright"), 7)).toBe(old);
});

test("daemons of several repositories keep apart what they write", () => {
  env = createTestEnv();
  const state = join(env.home, ".shipwright");
  const root = join(env.home, "shipwright-worktrees");
  expect(daemonWorktree(state, 7, "acme/web")).toBe(join(root, "acme/web/daemon-issue-7"));
  expect(daemonIssueLog(state, 7, "acme/web")).toBe(join(state, "logs/acme/web/issue-7.log"));
  expect(daemonIssueLog(state, 7)).toBe(join(state, "logs/issue-7.log"));
});

test("a view finds the process of whichever daemon runs", () => {
  env = createTestEnv();
  const state = join(env.home, ".shipwright");
  const main = join(state, "daemon.pid");
  expect(daemonPidFile(state)).toBe(main);
  const own = daemonRunDir(state, "acme/web");
  mkdirSync(own, { recursive: true });
  expect(daemonPidFile(state)).toBe(main);
  writeFileSync(join(own, "daemon.pid"), `${process.pid}\n`);
  expect(daemonPidFile(state)).toBe(join(own, "daemon.pid"));
  writeFileSync(main, `${process.pid}\n`);
  expect(daemonPidFile(state)).toBe(main);
});
