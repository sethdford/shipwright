import { describe, expect, test } from "bun:test";
import {
  DEFAULT_OVERSIGHT_MEMBERS,
  parseReviewSubmission,
  renderOversightMembers,
  renderOversightStats,
} from "./oversight";
import { analyzeFileCoverage, extractFunctionNames, scoreTestQuality } from "./testgen";

describe("testgen domain", () => {
  test("extracts bash/ts functions, calculates coverage gaps, and scores test quality", () => {
    const src = "alpha_func() {\n  echo a\n}\nbeta_func() {\n  echo b\n}\n";
    expect(extractFunctionNames(src)).toEqual(["alpha_func", "beta_func"]);
    const cov = analyzeFileCoverage("sample.sh", src, "alpha_func");
    expect(cov.coveragePct).toBe(50);
    expect(cov.untestedFunctions).toEqual(["beta_func"]);
    const q = scoreTestQuality("sample-test.sh", "assert_eq a a\nassert_contains b b\n");
    expect(q.assertions).toBeGreaterThanOrEqual(2);
    expect(q.score).toBeGreaterThan(40);
  });
});

describe("oversight domain", () => {
  test("parses review submissions and renders board members & statistics", () => {
    expect(renderOversightMembers(DEFAULT_OVERSIGHT_MEMBERS)).toContain("Oversight Board Members");
    expect(parseReviewSubmission([], "rev-1", "2026-12-18T00:00:00Z")).toBeNull();
    const rec = parseReviewSubmission(
      ["--pr", "42", "--description", "Security check"],
      "rev-1",
      "2026-12-18T00:00:00Z",
    );
    expect(rec?.pr).toBe("42");
    expect(renderOversightStats(rec ? [rec] : [])).toContain("Total Reviews: 1");
  });
});
