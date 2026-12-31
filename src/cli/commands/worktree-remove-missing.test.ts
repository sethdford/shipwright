import { describe, expect, test } from "bun:test";
import type { AgentWorktreePort } from "../../contexts/delivery";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { worktreeCommand } from "./worktree";

async function remove(name: string, dirs: Set<string>, clean = true) {
  const deleted: string[] = [];
  const port: Partial<AgentWorktreePort> = {
    repoRoot: async () => ok("/repo"),
    dirExists: async (path) => dirs.has(path),
    dirSizeMb: async () => 12,
    removeWorktreeGit: async (_root, path) => clean && dirs.delete(path),
    forceRemoveDir: async (path) => void dirs.delete(path),
    pruneWorktrees: async () => {},
    deleteBranch: async (_root, branch) => void deleted.push(branch),
  };
  const io = captureIO();
  const worktree = port as AgentWorktreePort;
  const ctx = commandContext(io, undefined, {}, undefined, { worktree });
  const code = await worktreeCommand.run(["remove", name], ctx);
  const out = io.outLines.join("\n");
  return { code, out, all: `${out}\n${io.errLines.join("\n")}`, deleted };
}

function expectMissing(res: Awaited<ReturnType<typeof remove>>, name: string) {
  expect(res.code).not.toBe(0);
  expect(res.all).toContain(`'${name}'`);
  expect(res.all).toMatch(/does not exist/i);
  expect(res.all).not.toContain("Removed worktree");
}

describe("worktree remove", () => {
  test("AC-1: a worktree that never existed is reported as missing", async () => {
    for (const name of ["nope", "agent-9"]) {
      expectMissing(await remove(name, new Set(["/repo/.worktrees/other"])), name);
    }
  });

  test("AC-2: an existing worktree is removed once, then is reported as missing", async () => {
    for (const [name, clean] of [
      ["a1", true],
      ["b2", false],
    ] as const) {
      const dirs = new Set([`/repo/.worktrees/${name}`]);
      const first = await remove(name, dirs, clean);
      expect(first.code).toBe(0);
      expect(first.out).toContain(`Removed worktree: ${name} (freed 12MB)`);
      expect(first.deleted).toEqual([`loop/${name}`]);
      expect(dirs.size).toBe(0);
      expectMissing(await remove(name, dirs, clean), name);
    }
  });
});
