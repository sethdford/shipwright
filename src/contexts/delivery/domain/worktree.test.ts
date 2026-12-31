import { describe, expect, test } from "bun:test";
import {
  defaultWorktreeBranch,
  formatAheadBehind,
  isSafeWorktreePath,
  leavesWorktreeDir,
  parseWorktreeArgs,
  renderWorktreeList,
  renderWorktreeStatus,
} from "./worktree";

describe("worktree domain", () => {
  test("defaultWorktreeBranch prefixes loop/", () => {
    expect(defaultWorktreeBranch("agent-1")).toBe("loop/agent-1");
  });

  test("isSafeWorktreePath rejects traversal and outside paths", () => {
    expect(isSafeWorktreePath("/repo/.worktrees", "/repo/.worktrees/agent-1")).toBe(true);
    expect(isSafeWorktreePath("/repo/.worktrees", "/repo/.worktrees")).toBe(false);
    expect(isSafeWorktreePath("/repo/.worktrees", "/repo/.worktrees/../etc")).toBe(false);
    expect(isSafeWorktreePath("/repo/.worktrees", "/other/agent-1")).toBe(false);
  });

  test.each([
    ["agent-1", false],
    ["v1..2", false],
    ["a/../b", false],
    ["/abs", false],
    ["..", true],
    ["../../esc", true],
    ["a/../../up", true],
    ["../.worktrees-x", true],
  ])("leavesWorktreeDir(%s) is %p", (name, leaves) => {
    expect(leavesWorktreeDir("/repo/.worktrees", name)).toBe(leaves);
  });

  test("parseWorktreeArgs handles all commands and errors", () => {
    expect(parseWorktreeArgs([])).toEqual({ ok: true, action: { kind: "help" } });
    expect(parseWorktreeArgs(["--help"])).toEqual({ ok: true, action: { kind: "help" } });
    expect(parseWorktreeArgs(["create", "a1"])).toEqual({
      ok: true,
      action: { kind: "create", name: "a1", branch: undefined },
    });
    expect(parseWorktreeArgs(["create", "a1", "--branch", "feat/x"])).toEqual({
      ok: true,
      action: { kind: "create", name: "a1", branch: "feat/x" },
    });
    expect(parseWorktreeArgs(["create"]).ok).toBe(false);
    expect(parseWorktreeArgs(["create", "a1", "--branch"]).ok).toBe(false);
    expect(parseWorktreeArgs(["create", "a1", "--bad"]).ok).toBe(false);
    expect(parseWorktreeArgs(["sync"]).ok).toBe(false);
    expect(parseWorktreeArgs(["merge"]).ok).toBe(false);
    expect(parseWorktreeArgs(["remove"]).ok).toBe(false);
    expect(parseWorktreeArgs(["bogus"]).ok).toBe(false);
  });

  test("formatAheadBehind covers all combinations", () => {
    expect(formatAheadBehind(null, 0)).toBe("?");
    expect(formatAheadBehind(0, 0)).toBe("up to date");
    expect(formatAheadBehind(3, 0)).toBe("3 ahead");
    expect(formatAheadBehind(0, 2)).toBe("2 behind");
    expect(formatAheadBehind(3, 2)).toBe("3 ahead, 2 behind");
  });

  test("renderWorktreeList and renderWorktreeStatus format empty and populated states", () => {
    expect(renderWorktreeList([])).toContain("No worktrees found.");
    expect(renderWorktreeStatus("main", [])).toContain("No worktrees found.");

    const entries = [{ name: "agent-1", branch: "loop/agent-1", ahead: 2, behind: 1, dirty: true }];
    const listOut = renderWorktreeList(entries);
    expect(listOut).toContain("AGENT WORKTREES");
    expect(listOut).toContain("agent-1");
    expect(listOut).toContain("2 ahead, 1 behind");

    const statusOut = renderWorktreeStatus("main", entries);
    expect(statusOut).toContain("WORKTREE STATUS");
    expect(statusOut).toContain("(dirty)");
  });
});
