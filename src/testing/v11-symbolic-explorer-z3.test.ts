import { describe, expect, test } from "bun:test";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import {
  compilePathConstraints,
  extractBranchGuards,
  parseZ3CounterexampleModel,
  synthesizeWitnessTest,
} from "../contexts/quality";

function evaluateOrder(amount: number, balance: number, fee: number): string {
  if (amount < 0) return "neg";
  if (amount > 1000) return "cap";
  if (balance >= amount && fee > 10) return "deep_edge_bug";
  return "ok";
}

describe("Live Z3 Agentic Symbolic Path Explorer (arXiv:2611.15596)", () => {
  test("real Z3 solves compound path constraints and its concrete witness hits the deep target branch on the first run", async () => {
    const src = `
      function evaluateOrder(amount: number, balance: number, fee: number): string {
        if (amount < 0) return "neg";
        if (amount > 1000) return "cap";
        if (balance >= amount && fee > 10) return "deep_edge_bug";
        return "ok";
      }
    `;
    const guards = extractBranchGuards(src);
    const goals = compilePathConstraints(guards);
    const deepGoal = goals.find((g) => g.pathId === "reach-br-3");
    if (!deepGoal) throw new Error("expected reach-br-3 goal");

    const runner = new BunProcessRunner();
    const res = await runner.run({
      argv: ["z3", "-in"],
      stdin: deepGoal.smtLib2,
      timeoutMs: 10_000,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trimStart().startsWith("sat")).toBe(true);

    const bindings = parseZ3CounterexampleModel(res.stdout);
    const tc = synthesizeWitnessTest("evaluateOrder", deepGoal.pathId, bindings);
    const amount = Number(tc.inputs.amount);
    const balance = Number(tc.inputs.balance);
    const fee = Number(tc.inputs.fee);

    // Executing the real target function on Z3's solved witness hits the exact deep branch!
    expect(evaluateOrder(amount, balance, fee)).toBe("deep_edge_bug");
    expect(tc.testCode).toContain("evaluateOrder(");
  });
});
