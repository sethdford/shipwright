import { describe, expect, it } from "bun:test";
import { classifySpecDiffVerdict, compileSpecDiff, parseZ3ImplicationOutput } from "./spec-diff";

describe("AutoSpec-Diff (ai-research Track 39)", () => {
  it("synthesizes Z3 weakening and tightening SMT-LIB2 obligations across spec versions", () => {
    const base = "- requests_per_min must be at most 100\n- All endpoints must require auth token";
    const head = "- requests_per_min must be at most 500\n- All endpoints must require auth token";
    const diff = compileSpecDiff(base, head, "v1.md", "v2.md");
    expect(diff.variables).toEqual(["requests_per_min"]);
    expect(diff.weakeningSmt2).toContain("(assert (<= requests_per_min 500))");
    expect(diff.weakeningSmt2).toContain("(assert (not (<= requests_per_min 100)))");
    expect(diff.removedSecurityReqs).toEqual([]);
  });

  it("flags removed security invariants and binder-negation weakening hazards fail-closed", () => {
    const base = "- All endpoints must enforce HMAC authentication tokens";
    const head = "- Not all endpoints require logging";
    const diff = compileSpecDiff(base, head);
    expect(diff.removedSecurityReqs).toHaveLength(1);
    expect(diff.hazards.some((h) => h.kind === "binder_negation_flip")).toBe(true);
    expect(classifySpecDiffVerdict(false, false, diff.removedSecurityReqs, diff.hazards)).toBe(
      "WEAKENED",
    );
  });

  it("parses Z3 model assignments into a compact counterexample witness", () => {
    const stdout = ["sat", "(model", "  (define-fun requests_per_min () Int 101)", ")"].join("\n");
    expect(parseZ3ImplicationOutput(stdout)).toEqual({
      ran: true,
      sat: true,
      witness: "requests_per_min=101",
    });
    expect(parseZ3ImplicationOutput("unsat\n")).toEqual({ ran: true, sat: false });
  });
});
