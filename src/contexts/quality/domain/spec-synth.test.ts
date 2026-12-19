import { describe, expect, test } from "bun:test";
import {
  extractFunctionSpecs,
  refineObligationFromCounterexample,
  synthesizeSpecsForSource,
} from "./spec-synth";

const SAMPLE_TS = `
export function clampScore(x: number): number {
  return Math.min(100, Math.max(0, x));
}
export function nonNegCost(usd: number): number {
  return Math.max(0, usd);
}
export function identityTag(name: string): string {
  return name.trim();
}
`;

describe("Automated Neuro-Symbolic Spec Synthesis", () => {
  test("extracts exported functions and detects bounds & non-negative guards", () => {
    const specs = extractFunctionSpecs(SAMPLE_TS);
    expect(specs).toHaveLength(3);
    expect(specs[0]?.name).toBe("clampScore");
    expect(specs[0]?.hasNonNegGuard).toBe(true);
    expect(specs[0]?.hasUpperBoundGuard).toBe(true);
    expect(specs[0]?.upperBoundValue).toBe(100);
    expect(specs[1]?.hasNonNegGuard).toBe(true);
    expect(specs[1]?.hasUpperBoundGuard).toBe(false);
  });

  test("synthesizes valid SMT-LIB2 obligations and Rattle #[total] stubs", () => {
    const bundle = synthesizeSpecsForSource(SAMPLE_TS, "src/sample.ts");
    expect(bundle.obligations).toHaveLength(3);
    expect(bundle.obligations[0]?.smtLib2).toContain("(check-sat)");
    expect(bundle.obligations[0]?.id).toBe("synth-clampScore-bounds");
    expect(bundle.rattleStub).toContain("#[total]");
    expect(bundle.rattleStub).toContain("ensures result >= 0 && result <= 100");
  });

  test("refines counterexamples with strengthened assumptions up to max depth", () => {
    const bundle = synthesizeSpecsForSource(SAMPLE_TS, "src/sample.ts");
    const ob = bundle.obligations[0];
    if (!ob) throw new Error("expected obligation");
    const refined = refineObligationFromCounterexample(ob, { x: "(- 5)" }, 0);
    expect(refined?.assumption).toBe("(assert (>= x 0))");
    expect(refined?.obligation.smtLib2).toContain("(assert (>= x 0))\n(check-sat)");
    expect(refineObligationFromCounterexample(ob, { x: "-1" }, 3)).toBeNull();
  });
});
