import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitAgentWorktree } from "../adapters/git/git-agent-worktree";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import { worktreeCommand } from "../cli/commands/worktree";
import type { ProcessRunner } from "../shared/kernel/ports";
import { captureIO, commandContext } from "./cli-harness";
import { createTestEnv, type TestEnv } from "./test-env";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

async function setup() {
  env = createTestEnv();
  const real = new BunProcessRunner();
  const gitEnv = {
    PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
    HOME: env.home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const runner: ProcessRunner = { run: (req) => real.run({ ...req, env: gitEnv }) };
  const outer = join(env.root, "outer");
  const repo = join(outer, "repo");
  mkdirSync(repo, { recursive: true });
  const git = async (...args: string[]) =>
    (await runner.run({ argv: ["git", ...args], cwd: repo })).stdout.trim();
  await git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "hello\n");
  await git("add", "README.md");
  await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");

  const create = async (...args: string[]) => {
    const io = captureIO();
    const worktree = new GitAgentWorktree(runner, repo);
    const ctx = commandContext(io, undefined, {}, undefined, { worktree });
    const code = await worktreeCommand.run(["create", ...args], ctx);
    return { code, all: [...io.outLines, ...io.errLines].join("\n") };
  };
  const folders = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  const state = async () => ({
    outer: folders(outer),
    repo: folders(repo),
    branches: await git("for-each-ref", "--format=%(refname:short)", "refs/heads"),
    worktrees: await git("worktree", "list", "--porcelain"),
  });
  return { repo, git, create, state };
}

describe("worktree create with a name that leads out of .worktrees", () => {
  test("AC-1: is refused, naming the value, with no folder and no branch", async () => {
    const { create, state } = await setup();
    const before = await state();
    const cases: string[][] = [
      ["../../esc", "--branch", "esc"],
      ["../sibling", "--branch", "feat2"],
      ["a/../../up", "--branch", "up"],
      ["..", "--branch", "dots"],
      ["../../plain"],
    ];
    for (const args of cases) {
      const res = await create(...args);
      expect({ args, refused: res.code !== 0 }).toEqual({ args, refused: true });
      expect(res.all).toContain(args[0] as string);
      expect(await state()).toEqual(before);
    }
  });

  test("AC-2: is refused while ordinary names are still created as before", async () => {
    for (const [extra, branch] of [
      [[], "loop/agent-1"],
      [["--branch", "feat"], "feat"],
    ] as const) {
      const { repo, git, create } = await setup();
      expect((await create("../../esc", "--branch", "esc")).code).not.toBe(0);

      const res = await create("agent-1", ...extra);
      expect(res.code).toBe(0);
      expect(res.all).toContain("Created worktree: agent-1");
      expect(res.all).toContain(`(branch: ${branch})`);
      const target = join(repo, ".worktrees", "agent-1");
      expect(existsSync(join(target, "README.md"))).toBe(true);
      expect(await git("-C", target, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch);
      env?.cleanup();
    }
  });
});
