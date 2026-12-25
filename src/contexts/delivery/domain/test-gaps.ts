/** What the round that closes test gaps asks for, and which of its patches may land (ADR-0078). */

import { mayBeTestFile } from "../../../shared/kernel/test-path";
import { isHighRiskPath } from "./high-risk-paths";
import { mayAutoMerge } from "./proof-attestation";

/** One file of a patch, as git counts it. `null` lines: git can't count them, as in a binary file. */
export interface PatchFile {
  readonly path: string;
  readonly added: number | null;
  readonly deleted: number | null;
}

/** A small wrong version of the change that every test accepts. */
export interface TestGap {
  readonly file: string;
  readonly line: number;
  readonly originalLine: string;
  readonly mutatedLine: string;
  readonly description: string;
}

export interface ChangeSize {
  readonly files: readonly string[];
  readonly lines: number;
}

/** Whether the merge rule could still say yes to a change of this size, if all its evidence were perfect. */
export function couldMergeAlone({ files, lines }: ChangeSize): boolean {
  return mayAutoMerge({
    highRiskFiles: files.filter(isHighRiskPath).length,
    linesChanged: lines,
    filesChanged: files.length,
    redteamFailed: false,
    hasReceipt: true,
    testsPassed: true,
    auditPassed: true,
    appProofFailed: false,
    mergeRiskBlocked: false,
    reviewApproved: true,
    mutationOk: true,
    unsigned: false,
  });
}

/**
 * Why the round's patch may not land, or null. It may only add lines to tests, never to a locked
 * one, and the change must stay small enough for the merge rule.
 */
export function refuseGapPatch(
  patch: readonly PatchFile[],
  change: ChangeSize,
  lockedTests: readonly string[],
): string | null {
  for (const { path, added, deleted } of patch) {
    if (!mayBeTestFile(path)) return `it changes ${path}, which is not a test`;
    if (lockedTests.includes(path)) return `it changes the locked test ${path}`;
    if (!added || deleted !== 0) return `it does more than add lines to ${path}`;
  }
  const after: ChangeSize = {
    files: [...new Set([...change.files, ...patch.map((f) => f.path)])],
    lines: patch.reduce((sum, f) => sum + (f.added ?? 0), change.lines),
  };
  return couldMergeAlone(after)
    ? null
    : `the change would have ${after.lines} lines in ${after.files.length} files, too many to merge without a person`;
}

export function gapGoal(requirements: string, gaps: readonly TestGap[]): string {
  const each = gaps.map((g) =>
    [
      `### ${g.file}:${g.line} (${g.description})`,
      `The code:       ${g.originalLine.trim()}`,
      `Wrong version:  ${g.mutatedLine.trim()}`,
    ].join("\n"),
  );
  return [
    "The change on this branch is finished and its tests pass. Do not change the code. Its tests have gaps: each wrong version below passes them all. Add tests that pass on the code as it is and fail on the wrong versions.",
    "Rules:",
    "- Only add lines to test files that are not locked, or add new test files. Change and delete nothing.",
    "- Test what the requirements ask for, by calling the code and checking what it does. Never read or search its source text.",
    "- When what the code does there looks like a bug, do not write a test that keeps it. Say so in your answer.",
    "- A wrong version that behaves exactly like the code needs no test. Say so in your answer.",
    "- Be brief: one table of cases is better than many tests.",
    `## Requirements\n${requirements}`,
    `## Wrong versions that pass\n${each.join("\n\n")}`,
  ].join("\n\n");
}
