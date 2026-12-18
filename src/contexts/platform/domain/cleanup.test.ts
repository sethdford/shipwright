import { describe, expect, test } from "bun:test";
import {
  filterOrphanedBranches,
  formatCleanupSummary,
  parseCleanupArgs,
  parsePipelineState,
  renderCleanupHelp,
} from "./cleanup";

describe("cleanup domain", () => {
  test("parses flags, help, and unknown options", () => {
    expect(parseCleanupArgs([])).toEqual({ kind: "run", force: false });
    expect(parseCleanupArgs(["--force"])).toEqual({ kind: "run", force: true });
    expect(parseCleanupArgs(["-f"])).toEqual({ kind: "run", force: true });
    expect(parseCleanupArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCleanupArgs(["--bogus"])).toEqual({
      kind: "error",
      message: "Unknown option: --bogus",
    });
    expect(renderCleanupHelp()).toContain("--force");
  });

  test("classifies pipeline state markdown", () => {
    expect(parsePipelineState("status: complete\nissue: 42\n")).toEqual({
      status: "complete",
      issue: "42",
      classification: "stale",
    });
    expect(parsePipelineState("status: running\nissue: 99\n").classification).toBe("active");
    expect(parsePipelineState("status: weird\n").classification).toBe("unknown");
  });

  test("filters orphaned branches excluding active worktrees", () => {
    expect(
      filterOrphanedBranches(
        ["  pipeline/issue-1", "  daemon/issue-2", "* pipeline/issue-3"],
        ["/tmp/worktrees/issue-2"],
      ),
    ).toEqual(["pipeline/issue-1", "pipeline/issue-3"]);
  });

  test("formats dry-run and force summaries", () => {
    const empty = {
      windowsFound: 0,
      windowsKilled: 0,
      teamsFound: 0,
      teamsRemoved: 0,
      tasksFound: 0,
      tasksRemoved: 0,
      artifactsFound: 0,
      artifactsRemoved: 0,
      checkpointsFound: 0,
      checkpointsRemoved: 0,
      heartbeatsFound: 0,
      heartbeatsRemoved: 0,
      branchesFound: 0,
      branchesRemoved: 0,
      stateReset: 0,
    };
    expect(formatCleanupSummary(empty, false).join("\n")).toContain("Everything is clean");
    expect(formatCleanupSummary(empty, true).join("\n")).toContain("Nothing to clean up");
    expect(formatCleanupSummary({ ...empty, teamsFound: 2 }, false).join("\n")).toContain(
      "Found 2 items to clean",
    );
    expect(
      formatCleanupSummary({ ...empty, teamsFound: 1, teamsRemoved: 1 }, true).join("\n"),
    ).toContain("Cleaned 1 items");
  });
});
