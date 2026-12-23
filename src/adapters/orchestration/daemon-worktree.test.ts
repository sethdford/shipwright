import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { daemonWorktree } from "./daemon-worktree";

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
