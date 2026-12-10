import { describe, expect, test } from "bun:test";
import type { AgentWorktreePort } from "../../contexts/delivery";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { worktreeCommand } from "./worktree";

function fakeWorktree(): AgentWorktreePort {
  return {
    repoRoot: async () => ok("/repo"),
    listWorktreeDirs: async () => [],
    dirExists: async () => false,
    ensureDir: async () => {},
    ensureGitignore: async () => false,
    currentBranch: async () => "main",
    revCount: async () => 0,
    isDirty: async () => false,
    verifyBranch: async () => true,
    createBranch: async () => {},
    addWorktree: async () => ok(undefined),
    syncWithMain: async () => ok(undefined),
    mergeBranch: async () => ok(undefined),
    removeWorktreeGit: async () => true,
    forceRemoveDir: async () => {},
    pruneWorktrees: async () => {},
    deleteBranch: async () => {},
    dirSizeMb: async () => 0,
    removeDirIfEmpty: async () => {},
  };
}

describe("worktree CLI command", () => {
  test("prints help and handles unknown commands", async () => {
    const io = captureIO();
    expect(await worktreeCommand.run(["help"], commandContext(io))).toBe(0);
    expect(io.outLines.join("\n")).toContain("USAGE");

    const io2 = captureIO();
    expect(await worktreeCommand.run(["bogus"], commandContext(io2))).toBe(1);
    expect(io2.errLines.join("\n")).toContain("Unknown command");
  });

  test("dispatches create and list through worktree port", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { worktree: fakeWorktree() });
    expect(await worktreeCommand.run(["create", "agent-1"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("agent-1");

    const io2 = captureIO();
    const ctx2 = commandContext(io2, undefined, {}, undefined, { worktree: fakeWorktree() });
    expect(await worktreeCommand.run(["list"], ctx2)).toBe(0);
    expect(io2.outLines.join("\n")).toContain("No worktrees found");
  });
});
