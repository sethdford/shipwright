import { describe, expect, test } from "bun:test";
import {
  buildRerunCommentBody,
  DEFAULT_RERUN_MARKER,
  evaluateReviewChecks,
  hasRerunRequest,
  parseReviewRerunArgs,
  renderReviewRerunHelp,
} from "./review-rerun";

describe("review-rerun domain", () => {
  test("parses subcommands and defaults", () => {
    expect(parseReviewRerunArgs([])).toEqual({ kind: "help" });
    expect(parseReviewRerunArgs(["request", "42", "abcdef1234"])).toEqual({
      kind: "request",
      prNumber: "42",
      headSha: "abcdef1234",
      reviewAgent: "shipwright",
    });
    expect(parseReviewRerunArgs(["check", "42"])).toEqual({ kind: "check", prNumber: "42" });
    expect(parseReviewRerunArgs(["wait", "42", "abc", "15"])).toEqual({
      kind: "wait",
      prNumber: "42",
      headSha: "abc",
      timeoutMinutes: 15,
    });
    expect(parseReviewRerunArgs(["bogus"])).toEqual({ kind: "unknown", subcommand: "bogus" });
    expect(renderReviewRerunHelp()).toContain("request");
  });

  test("deduplicates marker + SHA and formats canonical comment", () => {
    const body = buildRerunCommentBody(DEFAULT_RERUN_MARKER, "deadbeef1234", "coderabbit");
    expect(body).toContain(DEFAULT_RERUN_MARKER);
    expect(body).toContain("deadbee");
    expect(body).toContain("@coderabbit");
    expect(hasRerunRequest([body], DEFAULT_RERUN_MARKER, "deadbeef1234")).toBe(true);
    expect(hasRerunRequest([body], DEFAULT_RERUN_MARKER, "other999")).toBe(false);
    expect(hasRerunRequest(["plain comment"], DEFAULT_RERUN_MARKER, "deadbeef1234")).toBe(false);
  });

  test("evaluates review check runs", () => {
    expect(evaluateReviewChecks([])).toBe("none");
    expect(
      evaluateReviewChecks([{ name: "code-review", status: "in_progress", conclusion: null }]),
    ).toBe("pending");
    expect(
      evaluateReviewChecks([{ name: "AI Review", status: "completed", conclusion: "success" }]),
    ).toBe("passed");
    expect(
      evaluateReviewChecks([
        { name: "Code Review", status: "completed", conclusion: "action_required" },
      ]),
    ).toBe("failed");
  });
});
