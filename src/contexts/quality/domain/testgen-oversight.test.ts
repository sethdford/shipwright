import { describe, expect, test } from "bun:test";
import {
  DEFAULT_OVERSIGHT_CONFIG,
  DEFAULT_OVERSIGHT_MEMBERS,
  type OversightReviewRecord,
  parseGateArgs,
  parseReviewArgs,
  readBoard,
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
  test("parses its arguments", () => {
    expect(renderOversightMembers(DEFAULT_OVERSIGHT_MEMBERS)).toContain("Oversight Board Members");
    expect(parseReviewArgs([])).toBeNull();
    expect(parseReviewArgs(["--pr", "--json"])).toBeNull();
    const asked = parseReviewArgs(["--pr", "42", "--description", "Security check"]);
    expect(asked).toEqual({ pr: "42", description: "Security check" });
    const gate = parseGateArgs(["--diff", "/tmp/a.patch", "--reject-if", "2 critical findings"]);
    expect(gate).toMatchObject({ diffFile: "/tmp/a.patch", rejectIf: "2 critical findings" });
    expect(parseGateArgs(["--unknown"]).error).toContain("Unknown option");
  });

  test("statistics count every verdict", () => {
    const of = (status: OversightReviewRecord["status"]) => ({
      ...{ id: "rev-1", pr: "4", description: "d", created_at: "2026-12-18T00:00:00Z", status },
    });
    const told = renderOversightStats([of("approved"), of("rejected"), of("deadlock")]);
    expect(told).toMatch(/Total Reviews: 3\n +Approved: +1\n +Rejected: +1\n +Split: +1\n/);
  });

  test("settings that make no sense are refused, with what is wrong", () => {
    const members = JSON.stringify(DEFAULT_OVERSIGHT_MEMBERS);
    const config = (more: object) => JSON.stringify({ ...DEFAULT_OVERSIGHT_CONFIG, ...more });
    expect(readBoard(members, config({}))).toMatchObject({ config: { quorum: 2 } });
    expect(readBoard(members, config({ quorum: 0 }))).toContain("quorum");
    expect(readBoard(members, config({ quorum: 4 }))).toContain("more than the 3 members");
    expect(readBoard(members, config({ approval_threshold: 0 }))).toContain("approval_threshold");
    expect(readBoard("[]", config({}))).not.toBeObject();
    expect(readBoard(members, "{")).toContain("no valid JSON");
  });
});
