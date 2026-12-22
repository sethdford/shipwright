import { describe, expect, test } from "bun:test";
import {
  buildGateRecord,
  DEFAULT_OVERSIGHT_MEMBERS,
  parseGateArgs,
  parseReviewSubmission,
  renderOversightMembers,
  renderOversightStats,
} from "./oversight";
import { analyzeFileCoverage, extractFunctionNames, scoreTestQuality } from "./testgen";

describe("testgen domain", () => {
  test("sees arrow functions, but no other constants", () => {
    const source = [
      "export const add = (a: number, b: number): number => a + b;",
      "const load = async (id: string) => id;",
      "export const twice = n => n * 2;",
      "export const LIMIT = 5;",
      "const names = list.map((x) => x.name);",
    ].join("\n");
    expect(extractFunctionNames(source)).toEqual(["add", "load", "twice"]);
  });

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

  test("parses gate arguments and builds approved/rejected verdicts", () => {
    const okArgs = parseGateArgs([
      "--diff",
      "/tmp/a.patch",
      "--description",
      "Review",
      "--reject-if",
      "",
    ]);
    expect(okArgs.error).toBeUndefined();
    expect(buildGateRecord(okArgs, "rev-2", "2026-12-19T00:00:00Z").status).toBe("approved");
    const rejArgs = parseGateArgs(["--diff", "/tmp/a.patch", "--reject-if", "2 critical findings"]);
    expect(buildGateRecord(rejArgs, "rev-3", "2026-12-19T00:00:00Z").status).toBe("rejected");
    expect(parseGateArgs(["--unknown"]).error).toContain("Unknown option");
  });
});
