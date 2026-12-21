import { describe, expect, test } from "bun:test";
import {
  emptyBlackboard,
  extractPatchFilePaths,
  publishAttemptOutcome,
  renderBlackboardBrief,
} from "./shared-blackboard";

describe("Cross-Attempt Shared Blackboard (arXiv:2611.09798 + arXiv:2604.03632)", () => {
  test("extracts touched files, publishes verified dead-ends and witnesses, deduplicates, and renders brief", () => {
    const patch = [
      "diff --git a/src/auth.ts b/src/auth.ts",
      "--- a/src/auth.ts",
      "+++ b/src/auth.ts",
      "@@ -1 +1 @@",
      "+export const ok = true;",
    ].join("\n");
    const files = extractPatchFilePaths(patch);
    expect(files).toEqual(["src/auth.ts"]);

    let board = emptyBlackboard();
    board = publishAttemptOutcome(board, {
      attemptId: "a1",
      passed: false,
      touchedFiles: files,
      failureTail: "AssertionError: missing null guard on empty token",
      witnessNote: "Z3 witness: token='' triggers crash",
    });
    board = publishAttemptOutcome(board, {
      attemptId: "a2",
      passed: false,
      touchedFiles: files,
      failureTail: "AssertionError: missing null guard on empty token",
    });

    expect(board.attemptsContributed).toEqual(["a1", "a2"]);
    expect(board.facts.filter((f) => f.kind === "dead_end")).toHaveLength(1);
    expect(board.facts.some((f) => f.kind === "verified_witness")).toBe(true);

    const brief = renderBlackboardBrief(board);
    expect(brief).toContain("Cross-Attempt Shared Blackboard (2 prior attempt(s))");
    expect(brief).toContain("[dead_end · a1] [src/auth.ts]");
    expect(brief).toContain("Z3 witness: token='' triggers crash");
  });
});
