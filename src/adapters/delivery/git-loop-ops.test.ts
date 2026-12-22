import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitLoopOps } from "./git-loop-ops";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv | undefined;
afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

test("tests on the base commit find the installed packages, and leave them in place", async () => {
  env = await createTestEnv();
  const repo = join(env.root, "repo");
  mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(repo, "node_modules", "dep", "index.js"), "installed");
  writeFileSync(join(repo, "code.txt"), "old");
  const runner = new BunProcessRunner();
  const git = async (...args: string[]) => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const r = await runner.run({ argv: ["git", ...id, ...args], cwd: repo, timeoutMs: 20_000 });
    return r.stdout.trim();
  };
  await git("init", "-q");
  await git("add", "code.txt");
  await git("commit", "-qm", "init");
  const base = await git("rev-parse", "HEAD");
  writeFileSync(join(repo, "code.txt"), "new");

  const ops = new GitLoopOps(runner, PROC_ENV);
  const out = await ops.runBaseTests(repo, base, "cat code.txt node_modules/dep/index.js");
  expect(out?.trim()).toBe("oldinstalled");
  expect(existsSync(join(repo, "node_modules", "dep", "index.js"))).toBe(true);
});
