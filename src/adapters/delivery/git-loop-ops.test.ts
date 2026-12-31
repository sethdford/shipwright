import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitLoopOps } from "./git-loop-ops";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv | undefined;
afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

/** A repository whose first commit holds `files`, and a git that commits there. */
async function repoWith(files: Readonly<Record<string, string>>) {
  env = await createTestEnv();
  const repo = join(env.root, "repo");
  mkdirSync(repo);
  const runner = new BunProcessRunner();
  const git = async (...args: string[]) => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const r = await runner.run({ argv: ["git", ...id, ...args], cwd: repo, timeoutMs: 20_000 });
    return r.stdout.trim();
  };
  const commit = async (changed: Readonly<Record<string, string>>) => {
    for (const [name, text] of Object.entries(changed)) writeFileSync(join(repo, name), text);
    await git("add", ".");
    await git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  await git("init", "-q");
  await commit(files);
  return { repo, commit, ops: new GitLoopOps(runner, PROC_ENV) };
}

// In a Rust project a locked test that does not compile yet stopped all others on the base.
test("the base runs its own tests, not the acceptance tests that this run wrote", async () => {
  const { repo, commit, ops } = await repoWith({ "old.test": "old" });
  const base = await commit({ "new.test": "needs what is not built", "old.test": "edited" });
  const show = "ls *.test; cat old.test";
  expect(await ops.runBaseTests(repo, base, show, ["new.test", "old.test"])).toBe(
    "old.test\nold\n",
  );
  expect(await ops.runBaseTests(repo, base, show)).toContain("new.test");
});

test("the base runs once for each command", async () => {
  const { repo, commit, ops } = await repoWith({ a: "a" });
  const base = await commit({ b: "b" });
  const once = "date +%s%N";
  expect(await ops.runBaseTests(repo, base, once)).toBe(await ops.runBaseTests(repo, base, once));
  expect(await ops.runBaseTests(repo, base, "echo other")).toContain("other");
});

test("tests on the base commit find the installed packages, and leave them in place", async () => {
  const { repo, commit, ops } = await repoWith({ ".gitignore": "node_modules" });
  mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(repo, "node_modules", "dep", "index.js"), "installed");
  const base = await commit({ "code.txt": "old" });
  writeFileSync(join(repo, "code.txt"), "new");

  const out = await ops.runBaseTests(repo, base, "cat code.txt node_modules/dep/index.js");
  expect(out?.trim()).toBe("oldinstalled");
  expect(existsSync(join(repo, "node_modules", "dep", "index.js"))).toBe(true);
});

// better-auth: each of 20 packages has its own node_modules, so on the base no test ran at all.
test("tests on the base commit find the installed packages of every package", async () => {
  const { repo, commit } = await repoWith({ ".gitignore": "node_modules" });
  mkdirSync(join(repo, "packages", "a", "node_modules", "dep"), { recursive: true });
  writeFileSync(join(repo, "packages", "a", "node_modules", "dep", "index.js"), "nested");
  const base = await commit({ "code.txt": "old" });
  const gate = resolve(import.meta.dir, "../../../scripts/lib/test-gate-exec.sh");
  const ops = new GitLoopOps(new BunProcessRunner(), PROC_ENV, gate);

  const out = await ops.runBaseTests(repo, base, "cat packages/a/node_modules/dep/index.js");
  expect(out?.trim()).toBe("nested");
});
