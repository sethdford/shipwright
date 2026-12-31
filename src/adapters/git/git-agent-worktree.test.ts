import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWorktreeAction } from "../../contexts/delivery";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitAgentWorktree } from "./git-agent-worktree";

const PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin";
const real = new BunProcessRunner();

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function isolatedRunner(home: string): ProcessRunner {
  return {
    run: (req) =>
      real.run({
        ...req,
        env: {
          PATH,
          HOME: home,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      }),
  };
}

async function initRepo(runner: ProcessRunner, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  await runner.run({ argv: ["git", "init", "-q", "-b", "main"], cwd: dir });
  writeFileSync(join(dir, "README.md"), "hello\n");
  await runner.run({ argv: ["git", "add", "README.md"], cwd: dir });
  await runner.run({
    argv: ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"],
    cwd: dir,
  });
}

describe("GitAgentWorktree", () => {
  test("creates, lists, checks status, and removes real git worktrees", async () => {
    env = createTestEnv();
    const runner = isolatedRunner(env.home);
    const repo = join(env.root, "repo");
    await initRepo(runner, repo);
    const adapter = new GitAgentWorktree(runner, repo);

    const root = await adapter.repoRoot();
    expect(root.ok).toBe(true);
    expect(await adapter.ensureGitignore(repo)).toBe(true);
    expect(await adapter.ensureGitignore(repo)).toBe(false);
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toContain(".worktrees/");

    const wtDir = join(repo, ".worktrees");
    await adapter.ensureDir(wtDir);
    await adapter.createBranch(repo, "loop/a1");
    const added = await adapter.addWorktree(repo, join(wtDir, "a1"), "loop/a1");
    expect(added.ok).toBe(true);
    expect(await adapter.listWorktreeDirs(wtDir)).toEqual(["a1"]);
    expect(await adapter.isDirty(join(wtDir, "a1"))).toBe(false);

    writeFileSync(join(wtDir, "a1", "dirty.txt"), "x");
    expect(await adapter.isDirty(join(wtDir, "a1"))).toBe(true);

    expect(await adapter.removeWorktreeGit(repo, join(wtDir, "a1"))).toBe(true);
    await adapter.pruneWorktrees(repo);
    await adapter.deleteBranch(repo, "loop/a1");
    await adapter.removeDirIfEmpty(wtDir);
    expect(existsSync(wtDir)).toBe(false);
  });

  test("a forced remove still deletes the branch", async () => {
    env = createTestEnv();
    const runner = isolatedRunner(env.home);
    const repo = join(env.root, "repo");
    await initRepo(runner, repo);
    const failingRemove: ProcessRunner = {
      run: async (req) =>
        req.argv[1] === "worktree" && req.argv[2] === "remove"
          ? { exitCode: 1, stdout: "", stderr: "fatal: cannot remove", timedOut: false }
          : runner.run(req),
    };
    const adapter = new GitAgentWorktree(failingRemove, repo);
    await runWorktreeAction(adapter, { kind: "create", name: "b2" });
    expect(await adapter.verifyBranch(repo, "loop/b2")).toBe(true);

    const res = await runWorktreeAction(adapter, { kind: "remove", name: "b2" });

    expect(res.exitCode).toBe(0);
    expect(res.stdout.join("\n")).toContain("forcing");
    expect(existsSync(join(repo, ".worktrees", "b2"))).toBe(false);
    expect(await adapter.verifyBranch(repo, "loop/b2")).toBe(false);
  });
});
