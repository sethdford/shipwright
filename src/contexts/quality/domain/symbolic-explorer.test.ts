import { describe, expect, test } from "bun:test";
import {
  compilePathConstraints,
  extractBranchGuards,
  synthesizeWitnessTest,
} from "./symbolic-explorer";

describe("Agentic Symbolic Path Explorer (arXiv:2611.15596)", () => {
  test("extracts compound branch guards and compiles reachability path constraints with prior-guard negations", () => {
    const src = `
      export function evaluateOrder(amount: number, balance: number, fee: number): string {
        if (amount < 0) return "neg";
        if (amount > 1000) return "cap";
        if (balance >= amount && fee > 10) return "deep_edge_bug";
        return "ok";
      }
    `;
    const guards = extractBranchGuards(src);
    expect(guards).toHaveLength(3);
    expect(guards[2]?.smtExpr).toBe("(and (>= balance amount) (> fee 10))");

    const goals = compilePathConstraints(guards);
    expect(goals).toHaveLength(4);
    const deepGoal = goals[2];
    expect(deepGoal?.pathId).toBe("reach-br-3");
    expect(deepGoal?.smtLib2).toContain("(assert (not (< amount 0)))");
    expect(deepGoal?.smtLib2).toContain("(assert (not (> amount 1000)))");
    expect(deepGoal?.smtLib2).toContain("(assert (and (>= balance amount) (> fee 10)))");
  });

  test("synthesizes a concrete bun:test regression snippet from Z3 witness bindings", () => {
    const tc = synthesizeWitnessTest("evaluateOrder", "reach-br-3", [
      { name: "amount", sort: "Int", value: 100 },
      { name: "balance", sort: "Int", value: 100 },
      { name: "fee", sort: "Int", value: 11 },
    ]);
    expect(tc.inputs).toEqual({ amount: 100, balance: 100, fee: 11 });
    expect(tc.testCode).toContain('test("symbolic path reach-br-3');
    expect(tc.testCode).toContain("evaluateOrder(");
  });
});
