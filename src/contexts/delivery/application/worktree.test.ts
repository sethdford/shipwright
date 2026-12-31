import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { AgentWorktreePort } from "../worktree-ports";
import { runWorktreeAction } from "./worktree";

function fakePort(overrides: Partial<AgentWorktreePort> = {}): AgentWorktreePort {
  const dirs = new Set<string>();
  return {
    repoRoot: async () => ok("/repo"),
    listWorktreeDirs: async () => [...dirs].sort(),
    dirExists: async (p) => {
      if (p === "/repo/.worktrees") return dirs.size > 0;
      const name = p.replace("/repo/.worktrees/", "");
      return dirs.has(name);
    },
    ensureDir: async () => {},
    ensureGitignore: async () => true,
    currentBranch: async () => "main",
    revCount: async () => 1,
    isDirty: async () => false,
    verifyBranch: async () => true,
    createBranch: async () => {},
    addWorktree: async (_r, p) => {
      dirs.add(p.replace("/repo/.worktrees/", ""));
      return ok(undefined);
    },
    syncWithMain: async () => ok(undefined),
    mergeBranch: async () => ok(undefined),
    removeWorktreeGit: async (_r, p) => {
      dirs.delete(p.replace("/repo/.worktrees/", ""));
      return true;
    },
    forceRemoveDir: async () => {},
    pruneWorktrees: async () => {},
    deleteBranch: async () => {},
    dirSizeMb: async () => 12,
    removeDirIfEmpty: async () => {},
    ...overrides,
  };
}

describe("runWorktreeAction", () => {
  test("fails when outside a git repo", async () => {
    const port = fakePort({
      repoRoot: async () => err({ kind: "not_found", message: "no repo" }),
    });
    const res = await runWorktreeAction(port, { kind: "list" });
    expect(res.exitCode).toBe(1);
    expect(res.stderr[0]).toContain("Not inside a git repository");
  });

  test("create adds gitignore and creates worktree, idempotent when already present", async () => {
    const port = fakePort();
    const first = await runWorktreeAction(port, { kind: "create", name: "agent-1" });
    expect(first.exitCode).toBe(0);
    expect(first.stdout.join("\n")).toContain("Created worktree: agent-1");

    const second = await runWorktreeAction(port, { kind: "create", name: "agent-1" });
    expect(second.exitCode).toBe(0);
    expect(second.stdout.join("\n")).toContain("already exists");
  });

  test("create refuses a name leading outside even when that folder exists", async () => {
    const port = fakePort({ dirExists: async () => true });
    const res = await runWorktreeAction(port, { kind: "create", name: "../../esc" });
    expect(res.exitCode).toBe(1);
    expect(res.stderr[0]).toContain("'../../esc' leads out of /repo/.worktrees");
    expect(res.stdout).toEqual([]);
  });

  test("list and status report empty and populated worktrees", async () => {
    const port = fakePort({ isDirty: async () => true });
    expect((await runWorktreeAction(port, { kind: "list" })).stdout.join("\n")).toContain(
      "No worktrees found",
    );
    await runWorktreeAction(port, { kind: "create", name: "a1" });
    expect((await runWorktreeAction(port, { kind: "list" })).stdout.join("\n")).toContain("a1");
    expect((await runWorktreeAction(port, { kind: "status" })).stdout.join("\n")).toContain(
      "(dirty)",
    );
  });

  test("sync and sync-all handle missing worktrees and merge conflicts", async () => {
    const port = fakePort({
      syncWithMain: async () => err({ kind: "failed", message: "conflict" }),
    });
    expect((await runWorktreeAction(port, { kind: "sync", name: "missing" })).exitCode).toBe(1);
    await runWorktreeAction(port, { kind: "create", name: "a1" });
    const syncRes = await runWorktreeAction(port, { kind: "sync", name: "a1" });
    expect(syncRes.exitCode).toBe(1);
    expect(syncRes.stdout.join("\n")).toContain("Merge conflict");

    const allRes = await runWorktreeAction(port, { kind: "sync-all" });
    expect(allRes.exitCode).toBe(0);
    expect(allRes.stdout.join("\n")).toContain("1 had conflicts");
  });

  test("merge, merge-all, remove, and cleanup", async () => {
    const port = fakePort();
    await runWorktreeAction(port, { kind: "create", name: "a1" });
    expect((await runWorktreeAction(port, { kind: "merge", name: "a1" })).exitCode).toBe(0);
    expect((await runWorktreeAction(port, { kind: "merge-all" })).exitCode).toBe(0);

    const rmRes = await runWorktreeAction(port, { kind: "remove", name: "a1" });
    expect(rmRes.exitCode).toBe(0);
    expect(rmRes.stdout.join("\n")).toContain("freed 12MB");

    const cleanRes = await runWorktreeAction(port, { kind: "cleanup" });
    expect(cleanRes.exitCode).toBe(0);
    expect(cleanRes.stdout.join("\n")).toContain("Nothing to clean up");
  });

  test("removing a missing worktree deletes no branch and prunes nothing", async () => {
    const changes: string[] = [];
    const port = fakePort({
      deleteBranch: async () => void changes.push("deleteBranch"),
      pruneWorktrees: async () => void changes.push("prune"),
    });
    const res = await runWorktreeAction(port, { kind: "remove", name: "nope" });
    expect(res).toEqual({
      stdout: [],
      stderr: ["✗ Worktree 'nope' does not exist."],
      exitCode: 1,
    });
    expect(changes).toEqual([]);
  });
});
