import { describe, expect, test } from "bun:test";
import {
  backTranslateVirContrapuntal,
  compileSpecToVir,
  lowerVirAllTargets,
  lowerVirToLean4,
  lowerVirToSmt2,
  lowerVirToTsGuards,
} from "./verification-ir";

describe("Verification IR (VIR-1) & Multi-Logic Lowering (ADR-0037)", () => {
  const sampleSpec = [
    "# Rate Limiter Contract",
    "Precondition: tokens >= 0",
    "Invariant: tokens <= 100",
    "Postcondition: burst > 0",
  ].join("\n");

  test("compiles natural-language spec into typed VirDocument with variables and transitions", () => {
    const vir = compileSpecToVir(sampleSpec, "RateLimiter");
    expect(vir.schema).toBe("vir-1");
    expect(vir.name).toBe("RateLimiter");
    expect(vir.variables.map((v) => v.name)).toEqual(["tokens", "burst"]);
    expect(vir.constraints).toHaveLength(3);
    expect(vir.constraints[0]?.kind).toBe("precondition");
    expect(vir.constraints[1]?.kind).toBe("invariant");
    expect(vir.constraints[2]?.kind).toBe("postcondition");
    expect(vir.transitions).toHaveLength(1);
    expect(vir.warnings).toEqual([]);
  });

  test("lowers the same VIR simultaneously to Z3 SMT-LIB2, Lean 4, TS guards, and contrapuntal rows", () => {
    const bundle = lowerVirAllTargets(sampleSpec, "RateLimiter");
    expect(bundle.smt2).toContain("(set-logic QF_LIA)");
    expect(bundle.smt2).toContain("(assert (! (>= tokens 0) :named VIR-001))");
    expect(bundle.smt2).toContain("(assert (! (<= tokens 100) :named VIR-002))");
    expect(bundle.lean4).toContain("structure RateLimiterState where");
    expect(bundle.lean4).toContain("(s.tokens ≥ 0) ∧ (s.tokens ≤ 100) ∧ (s.burst > 0)");
    expect(bundle.tsGuards).toContain("export function assertRateLimiter");
    expect(bundle.tsGuards).toContain("if (!(state.tokens >= 0))");
    expect(bundle.contrapuntal).toHaveLength(3);
    expect(bundle.contrapuntal[0]?.mustAccept).toBe("tokens = 0");
    expect(bundle.contrapuntal[0]?.mustReject).toBe("tokens = -1");
  });

  test("backTranslateVirContrapuntal produces exact off-by-one boundary checks for strict > and <", () => {
    const vir = compileSpecToVir(
      "Invariant: depth > 2\nInvariant: depth < 5\nInvariant: code != 0",
    );
    const rows = backTranslateVirContrapuntal(vir);
    expect(rows[0]).toMatchObject({ mustAccept: "depth = 3", mustReject: "depth = 2" });
    expect(rows[1]).toMatchObject({ mustAccept: "depth = 4", mustReject: "depth = 5" });
    expect(rows[2]).toMatchObject({ mustAccept: "code = 1", mustReject: "code = 0" });
  });

  test("lowers contradictory VIR constraints with named assertions for unsat-core extraction", () => {
    const badSmt = lowerVirToSmt2(compileSpecToVir("Invariant: x >= 10\nInvariant: x <= 3"));
    expect(badSmt).toContain("(set-option :produce-unsat-cores true)");
    expect(badSmt).toContain("(assert (! (>= x 10) :named VIR-001))");
    expect(badSmt).toContain("(assert (! (<= x 3) :named VIR-002))");
    expect(badSmt).toContain("(get-unsat-core)");
  });

  test("warns cleanly when no numeric constraints are present", () => {
    const vir = compileSpecToVir("Just some prose without numbers.");
    expect(vir.constraints).toEqual([]);
    expect(vir.warnings.length).toBeGreaterThan(0);
    expect(lowerVirToLean4(vir)).toContain("True");
    expect(lowerVirToTsGuards(vir)).toContain("export function assertSpecContract");
  });
});
