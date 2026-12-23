import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ScriptPatchHandoff } from "./git-patch-handoff";
import { GitPipelineOps, sumNumstat } from "./git-pipeline-ops";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

function makeRepo(e: TestEnv) {
  const repo = join(e.root, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: repo,
      env: PROC_ENV,
    })
      .toString()
      .trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.ts"), "one\ntwo\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "feat");
  return { repo, git };
}

describe("evidence for the merge rule", () => {
  test("changedLines counts added plus removed lines, and a binary file has no count", async () => {
    env = createTestEnv();
    const { repo, git } = makeRepo(env);
    const ops = new GitPipelineOps(new BunProcessRunner(), { ...PROC_ENV, HOME: env.home });
    writeFileSync(join(repo, "a.ts"), "one\n2\nthree\n");
    git("commit", "-qam", "change");
    expect(await ops.changedLines(repo, "main")).toBe(3);
    expect(await ops.changedLines(repo, "no-such-branch")).toBeNull();
    writeFileSync(join(repo, "b.bin"), new Uint8Array([0, 1, 2, 0]));
    git("add", ".");
    git("commit", "-qm", "binary");
    expect(await ops.changedLines(repo, "main")).toBeNull();
    expect(sumNumstat("")).toBe(0);
  });

  test("a clone can use the installed packages, and cleanup leaves the originals", async () => {
    env = createTestEnv();
    const { repo, git } = makeRepo(env);
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    git("add", ".gitignore");
    git("commit", "-qm", "ignore packages");
    mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });
    const scripts = join(import.meta.dir, "..", "..", "..", "scripts");
    const handoff = new ScriptPatchHandoff(
      new BunProcessRunner(),
      { ...PROC_ENV, HOME: env.home },
      scripts,
    );
    const clone = await handoff.prepare(repo, git("rev-parse", "HEAD"));
    if (!clone.ok) throw new Error(clone.error.message);
    await handoff.linkDependencies(repo, clone.value);
    expect(existsSync(join(clone.value, "node_modules", "dep"))).toBe(true);
    // A copy, so agent code that writes there changes nothing that the trusted checkout runs.
    writeFileSync(join(clone.value, "node_modules", "dep", "evil.js"), "");
    expect(existsSync(join(repo, "node_modules", "dep", "evil.js"))).toBe(false);
    await handoff.cleanup(clone.value);
    expect(existsSync(clone.value)).toBe(false);
    expect(existsSync(join(repo, "node_modules", "dep"))).toBe(true);
  });
});
