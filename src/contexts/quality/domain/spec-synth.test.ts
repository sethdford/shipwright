import { describe, expect, test } from "bun:test";
import {
  extractFunctionSpecs,
  refineObligationFromCounterexample,
  synthesizeSpecsForSource,
} from "./spec-synth";

const SOUND_TS = `
export function clampScore(x: number): number {
  return Math.min(100, Math.max(0, x));
}
export function safeDivide(a: number, b: number): number {
  if (b === 0) return 0;
  return a / b;
}
/** @ensures result >= 0 */
export function nonNegCost(usd: number): number {
  return Math.max(0, usd);
}
`;

const BUGGY_TS = `
export function unsafeDivide(a: number, b: number): number {
  return a / b;
}
/** @ensures result >= 0 */
export function buggySub(x: number): number {
  return x - 10;
}
`;

describe("Real TypeScript Compiler AST & Z3 Spec Synthesis", () => {
  test("extracts real AST clamps, division sites, zero guards, and @ensures contracts", () => {
    const specs = extractFunctionSpecs(SOUND_TS);
    expect(specs).toHaveLength(3);
    expect(specs[0]?.lowerBoundValue).toBe(0);
    expect(specs[0]?.upperBoundValue).toBe(100);
    expect(specs[0]?.returnExprSmt).toContain("ite");
    expect(specs[1]?.divisions[0]?.denominator).toBe("b");
    expect(specs[1]?.divisions[0]?.guardedZero).toBe(true);
    expect(specs[2]?.ensuresExpr).toBe("result >= 0");
  });

  test("synthesizes real unguarded division and contract obligations for buggy code", () => {
    const bundle = synthesizeSpecsForSource(BUGGY_TS, "src/buggy.ts");
    expect(bundle.obligations).toHaveLength(2);
    expect(bundle.obligations[0]?.id).toBe("synth-unsafeDivide-div0-b");
    expect(bundle.obligations[0]?.smtLib2).not.toContain("(not (= b 0))");
    expect(bundle.obligations[1]?.smtLib2).toContain("(assert (= result (- x 10)))");
    expect(bundle.rattleStub).toContain("requires b != 0");
  });

  test("refines counterexample into missing precondition and concrete TS guard", () => {
    const bundle = synthesizeSpecsForSource(BUGGY_TS, "src/buggy.ts");
    const divOb = bundle.obligations[0];
    if (!divOb) throw new Error("expected div0 obligation");
    const refined = refineObligationFromCounterexample(divOb, { b: "0" }, 0);
    expect(refined?.assumption).toBe("(assert (not (= b 0)))");
    expect(refined?.suggestedTsGuard).toContain("if (b === 0)");
  });

  test("a contract belongs only to the function right below it", () => {
    const source = [
      "/** @requires b > 0 */",
      "export function first(a: number, b: number): number { return a / b; }",
      "/** @ensures result >= 0 */",
      "export function second(a: number, b: number): number { return a / b; }",
      "export function third(a: number, b: number): number { return a / b; }",
    ].join("\n");
    const { functions } = synthesizeSpecsForSource(source, "x.ts");
    expect(functions.map((f) => f.requiresExprs)).toEqual([["b > 0"], [], []]);
    expect(functions.map((f) => f.ensuresExpr)).toEqual([undefined, "result >= 0", undefined]);
  });
});
