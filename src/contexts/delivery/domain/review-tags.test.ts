import { describe, expect, test } from "bun:test";
import { parseReviewVerdict } from "./proof-receipt";
import { lockedTestConcerns } from "./review-locked-tests";
import { saysNoneFound, taggedFindings } from "./review-tags";

const CLEAN = [
  "## Review",
  "The detectors match the issue.",
  "No [Blocking], [Critical] or [Locked] issues found.",
  "VERDICT: APPROVE",
].join("\n");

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
    ])
      expect({ line, none: saysNoneFound(line) }).toEqual({ line, none: true });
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
