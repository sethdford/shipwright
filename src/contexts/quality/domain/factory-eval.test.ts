import { describe, expect, test } from "bun:test";
import {
  type FactoryEvalCaseRun,
  gateFactoryEval,
  renderFactoryEvalMarkdown,
  summarizeFactoryEval,
} from "./factory-eval";

const mkRun = (id: string, overrides: Partial<FactoryEvalCaseRun> = {}): FactoryEvalCaseRun => ({
  caseId: id,
  passed: true,
  attemptsUsed: 1,
  selfHealCycles: 0,
  holdoutPassed: true,
  costUsd: 1.0,
  leadTimeMs: 60_000,
  ...overrides,
});

describe("factory-eval metrics and regression gate", () => {
  test("computes pass@1, rework, holdout pass rate, cost per pass, and promotes improvements", () => {
    const base = summarizeFactoryEval([
      mkRun("c1", { selfHealCycles: 1, costUsd: 2.0, leadTimeMs: 120_000 }),
      mkRun("c2", { costUsd: 1.8, leadTimeMs: 100_000 }),
      mkRun("c3", { passed: false, holdoutPassed: false, costUsd: 1.5, leadTimeMs: 150_000 }),
      mkRun("c4", { costUsd: 1.5, leadTimeMs: 90_000 }),
    ]);
    const cand = summarizeFactoryEval([
      mkRun("c1", { costUsd: 1.0, leadTimeMs: 50_000 }),
      mkRun("c2", { costUsd: 1.1, leadTimeMs: 55_000 }),
      mkRun("c3", { costUsd: 1.2, leadTimeMs: 80_000 }),
      mkRun("c4", { costUsd: 0.9, leadTimeMs: 45_000 }),
    ]);

    expect(cand.passAt1Rate).toBe(1);
    expect(cand.reworkRate).toBe(0);
    expect(cand.avgCostPerPassUsd).toBe(1.05);

    const gate = gateFactoryEval(cand, base);
    expect(gate.verdict).toBe("promote");
    expect(gate.improvements.length).toBeGreaterThanOrEqual(2);
    const md = renderFactoryEvalMarkdown(gate);
    expect(md).toContain("Factory Eval Gate: PROMOTE");
    expect(md).toContain("Holdout Pass");
  });

  test("fails closed with regress when holdout pass rate or overall pass rate drops", () => {
    const base = summarizeFactoryEval([mkRun("1"), mkRun("2"), mkRun("3"), mkRun("4")]);
    const bad = summarizeFactoryEval([
      mkRun("1"),
      mkRun("2", { passed: false, holdoutPassed: false, selfHealCycles: 2, costUsd: 4.0 }),
      mkRun("3", { passed: true, holdoutPassed: false }),
      mkRun("4"),
    ]);
    const gate = gateFactoryEval(bad, base);
    expect(gate.verdict).toBe("regress");
    expect(gate.regressions.length).toBeGreaterThanOrEqual(2);
  });
});
