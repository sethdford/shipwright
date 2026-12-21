import { describe, expect, test } from "bun:test";
import {
  compileDroDriftSmt2,
  computeWassersteinDroCvar,
  evaluateDroBatsBudget,
  evaluateDroCanarySlo,
  evaluateRockafellarUryasev,
} from "./dro-tailcvar";

describe("dro-tailcvar Wasserstein-1 DRO Remark 6.6 & Rockafellar-Uryasev (v13.0 Pillar 6)", () => {
  test("computes exact empirical CVaR_alpha attaining Rockafellar-Uryasev infimum and Remark 6.6 penalty", () => {
    const losses = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const res = computeWassersteinDroCvar(losses, 0.2, 4);
    expect(res.valid).toBe(true);
    // Top 20% of 10 samples are 90 and 100 -> mean = 95, quantileTau = 80
    expect(res.quantileTau).toBe(80);
    expect(res.empiricalCvar).toBe(95);
    // Wasserstein-1 Remark 6.6 penalty: epsilon / alpha = 4 / 0.2 = 20 -> 115
    expect(res.wassersteinPenalty).toBe(20);
    expect(res.droTailCvar).toBe(115);

    // Rockafellar-Uryasev infimum property: every other tau gives >= empiricalCvar
    for (const tau of [-50, 0, 50, 75, 80, 85, 95, 120]) {
      expect(evaluateRockafellarUryasev(losses, 0.2, tau)).toBeGreaterThanOrEqual(
        res.empiricalCvar - 1e-9,
      );
    }
  });

  test("fails closed on empty arrays, NaN, invalid alpha, or negative epsilon", () => {
    expect(computeWassersteinDroCvar([], 0.2, 1).valid).toBe(false);
    expect(computeWassersteinDroCvar([1, Number.NaN], 0.2, 1).valid).toBe(false);
    expect(computeWassersteinDroCvar([1, 2], 0, 1).valid).toBe(false);
    expect(computeWassersteinDroCvar([1, 2], 1.5, 1).valid).toBe(false);
    expect(computeWassersteinDroCvar([1, 2], 0.2, -0.1).valid).toBe(false);
  });

  test("gates BATS budget caps and progressive canary SLO rollbacks under tail shift", () => {
    const safeBats = evaluateDroBatsBudget({
      historicalCostsUsd: [0.2, 0.25, 0.3, 0.4, 0.5],
      remainingBudgetUsd: 2.0,
      alpha: 0.2,
      epsilon: 0.05,
    });
    expect(safeBats.decision).toBe("ALLOW");

    const riskyBats = evaluateDroBatsBudget({
      historicalCostsUsd: [0.2, 0.25, 0.3, 0.4, 0.9],
      remainingBudgetUsd: 1.0,
      alpha: 0.2,
      epsilon: 0.1,
    });
    expect(riskyBats.decision).toBe("DENY_TAIL_RISK");

    const safeCanary = evaluateDroCanarySlo({
      sampleLatenciesMs: [50, 60, 70, 80, 90],
      sloLimitMs: 200,
      alpha: 0.2,
      epsilon: 10,
    });
    expect(safeCanary.decision).toBe("ADVANCE");
    expect(safeCanary.rollback).toBe(false);

    const breachCanary = evaluateDroCanarySlo({
      sampleLatenciesMs: [100, 140, 180, 210, 230],
      sloLimitMs: 250,
      alpha: 0.2,
      epsilon: 10,
    });
    expect(breachCanary.decision).toBe("ROLLBACK_DRO_TAIL_BREACH");
    expect(breachCanary.rollback).toBe(true);
  });

  test("compiles Z3 QF_LRA continuous drift certificate", () => {
    const smt2 = compileDroDriftSmt2(180.5, 200, 10);
    expect(smt2).toContain("(set-logic QF_LRA)");
    expect(smt2).toContain("(declare-const drift Real)");
    expect(smt2).toContain("(check-sat)");
  });
});
