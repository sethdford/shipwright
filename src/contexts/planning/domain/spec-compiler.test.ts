import { describe, expect, it } from "bun:test";
import { compileFormalSpec, detectStaticContradictions, parseZ3SpecOutput } from "./spec-compiler";

describe("compileFormalSpec (v7.0 Pillar 1)", () => {
  it("compiles requirements into atomic REQ-NNN atoms, SMT-LIB2, and boundary questions", () => {
    const md = [
      "# Rate Limiter Spec",
      "- requests_per_min must be at most 100",
      "- All endpoints must enforce HMAC authentication tokens",
    ].join("\n");
    const compiled = compileFormalSpec(md, "rate-limit.md");
    expect(compiled.requirements).toHaveLength(2);
    expect(compiled.requirements[0]?.id).toBe("REQ-001");
    expect(compiled.requirements[0]?.constraint).toEqual({
      variable: "requests_per_min",
      op: "<=",
      value: 100,
    });
    expect(compiled.requirements[1]?.category).toBe("security_invariant");
    expect(compiled.smt2).toContain("(declare-const requests_per_min Int)");
    expect(compiled.smt2).toContain(":named REQ-001");
    expect(compiled.missingBoundaryQuestions.some((q) => q.includes("lower bound"))).toBe(true);
  });

  it("detects mathematical contradictions both statically and from Z3 unsat-core output", () => {
    const contradictory = [
      "- timeout_ms must be at least 5000",
      "- timeout_ms must be at most 1000",
    ].join("\n");
    const compiled = compileFormalSpec(contradictory);
    expect(detectStaticContradictions(compiled.requirements)).toEqual(["REQ-001", "REQ-002"]);
    expect(parseZ3SpecOutput("unsat\n(REQ-001 REQ-002)\n")).toEqual({
      satisfiable: false,
      contradictingReqIds: ["REQ-001", "REQ-002"],
    });
  });
});
