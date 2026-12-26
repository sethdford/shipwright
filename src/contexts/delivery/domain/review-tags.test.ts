import { describe, expect, test } from "bun:test";
import { parseReviewVerdict } from "./proof-receipt";
import { lockedTestConcerns } from "./review-locked-tests";
import { taggedFindings } from "./review-tags";

const CLEAN = [
  "## Review",
  "The detectors match the issue.",
  "No [Blocking], [Critical] or [Locked] issues found.",
  "VERDICT: APPROVE",
].join("\n");

const ANY_TAG = /\[(Blocking|Critical|Locked|Gap)\]/;

describe("a line that says no tagged finding exists is not a finding (#9243)", () => {
  test("a clean review with the tags in its 'none found' line approves", () => {
    const v = parseReviewVerdict(CLEAN);
    expect(v.approved).toBe(true);
    expect(v.blockingFindings).toEqual([]);
    expect(lockedTestConcerns(CLEAN)).toEqual([]);
  });

  test("the usual ways of saying none", () => {
    for (const line of [
      "No [Blocking] or [Critical] issues.",
      "There are no [Critical] problems in this change.",
      "0 [Blocking] issues",
      "> I found no [Locked] concerns",
      "No [Blocking] or [Critical] correctness or security issues.",
      "I did not find any **[Critical]** problems, and this is not a [Blocking] issue.",
      "That isn't a [Blocking] issue.",
      "No blocking or [Critical] findings.",
      "The locked tests are right, and I found no [Locked] or [Gap] findings.",
      "- **[Blocking]:** none.",
      "[Critical] or [Locked] findings: none",
    ])
      expect({ line, findings: taggedFindings(line, ANY_TAG) }).toEqual({ line, findings: [] });
  });

  test("the words may come at the end of the line (#9248)", () => {
    const line =
      "**Locked test** (`roi-days-validation.test.ts`): it matches the implementation. Nothing in it is wrong, so there's no `[Locked]` finding.";
    expect(lockedTestConcerns(line)).toEqual([]);
    expect(parseReviewVerdict(`${line}\nVERDICT: APPROVE`).approved).toBe(true);
  });

  test("a real tag on the same line still counts", () => {
    for (const line of [
      "No [Blocking] findings. [Locked] The test expects 3 where the issue says 4.",
      "No [Critical] issues, but [Blocking] src/a.ts drops the last row",
      "[Locked] The test is wrong, though there is no [Blocking] issue in the code.",
      "2. **[Locked] The test misses lines added after `Output tokens`.** The comparison stops there.",
      "No [Locked] findings. [Gap] f(-1) is not tried",
      "No [Blocking] issues except the token that src/a.ts prints",
      "None of the [Blocking] issues from the last round is fixed.",
      "There is no test for the [Critical] path, and that is a problem",
      "[Blocking] none of the inputs are checked",
      "[Blocking] No issues are filed when the token is missing",
    ])
      expect({ line, findings: taggedFindings(line, ANY_TAG) }).toEqual({ line, findings: [line] });
  });

  test("real findings still count, also when they mention 'no'", () => {
    const report = [
      "- [Blocking] src/a.ts:12 returns no value when the file is missing",
      "1. [Critical] Nothing checks the token: no issues with the rest.",
      "- No input check on the path [Blocking]: a caller can read any file.",
      "[Locked] The acceptance test expects no trailing newline, which the issue never asks for",
      "VERDICT: APPROVE",
    ].join("\n");
    expect(taggedFindings(report, /\[(Blocking|Critical)\]/)).toHaveLength(3);
    expect(parseReviewVerdict(report).approved).toBe(false);
    expect(lockedTestConcerns(report)).toHaveLength(1);
  });
});
