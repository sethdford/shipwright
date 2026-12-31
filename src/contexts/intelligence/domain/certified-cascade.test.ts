import { describe, expect, test } from "bun:test";
import {
  clopperPearsonUcb,
  decideCascadeStep,
  evaluateCascadeEconomics,
  planCertifiedCascade,
} from "./certified-cascade";

describe("CertifiedCascade Router (ai-research Track 48)", () => {
  test("computes exact finite-sample Clopper-Pearson UCB matching scipy beta.ppf", () => {
    const ucb0 = clopperPearsonUcb(0, 300, 0.01);
    expect(ucb0).toBeGreaterThan(0.015);
    expect(ucb0).toBeLessThan(0.0155);

    const ucb1 = clopperPearsonUcb(1, 300, 0.01);
    expect(ucb1).toBeGreaterThan(0.0215);
    expect(ucb1).toBeLessThan(0.0225);

    const ucb25 = clopperPearsonUcb(25, 300, 0.01);
    expect(ucb25).toBeCloseTo(0.127888, 4);
    expect(clopperPearsonUcb(26, 300, 0.01)).toBeCloseTo(0.131825, 4);

    expect(clopperPearsonUcb(0, 0, 0.01)).toBe(1);
    expect(clopperPearsonUcb(10, 10, 0.01)).toBe(1);
  });

  test("computes cost and speed from the escalation rate; the inputs are made up, not measured", () => {
    const econ = evaluateCascadeEconomics({
      smallCostPerReq: 0.0001,
      verifierCostPerReq: 0.00001,
      frontierCostPerReq: 0.005,
      smallLatencyMs: 180,
      verifierLatencyMs: 2,
      frontierLatencyMs: 2400,
      escalationRate: 0.2233,
    });
    expect(econ.strictlyCheaper).toBe(true);
    expect(econ.strictlyFaster).toBe(true);
    expect(econ.costSavingsFactor).toBeGreaterThanOrEqual(4.0);
    expect(econ.latencySpeedupFactor).toBeGreaterThanOrEqual(3.3);
    expect(econ.breakevenEscalationRate).toBeCloseTo(0.978, 3);
  });

  test("accepts fast candidate only when deterministic verifier passes and CP UCB <= alpha", () => {
    const accepted = decideCascadeStep({
      stage: "build",
      tier: "M",
      fastModel: "haiku",
      frontierModel: "opus",
      verifierPassed: true,
      verifierKind: "z3",
      calFailures: 0,
      calSamples: 300,
      alpha: 0.05,
      delta: 0.01,
    });
    expect(accepted.action).toBe("ACCEPT_FAST");
    expect(accepted.selectedModel).toBe("haiku");
    expect(accepted.certifiedRiskBounded).toBe(true);

    const verifierFail = decideCascadeStep({
      stage: "build",
      tier: "M",
      fastModel: "haiku",
      frontierModel: "opus",
      verifierPassed: false,
      verifierKind: "z3",
      calFailures: 0,
      calSamples: 300,
      alpha: 0.05,
      delta: 0.01,
    });
    expect(verifierFail.action).toBe("ESCALATE_FRONTIER");
    expect(verifierFail.selectedModel).toBe("opus");

    const uncalibrated = decideCascadeStep({
      stage: "build",
      tier: "M",
      fastModel: "haiku",
      frontierModel: "opus",
      verifierPassed: true,
      verifierKind: "ast",
      calFailures: 0,
      calSamples: 20, // 99% UCB = 20.57% > 5% alpha -> fail closed
      alpha: 0.05,
      delta: 0.01,
    });
    expect(uncalibrated.action).toBe("ESCALATE_FRONTIER");
    expect(uncalibrated.certifiedRiskBounded).toBe(false);
  });

  test("plans certified small-to-frontier cascade from catalog", () => {
    const plan = planCertifiedCascade("build", "M", ["anthropic"], { calSamples: 300 });
    expect(plan.fastCandidate.id).toBe("haiku");
    expect(plan.frontierFallback.id).toBe("opus");
    expect(plan.certifiedRiskBounded).toBe(true);
    expect(plan.economics.strictlyCheaper).toBe(true);
    expect(plan.economics.costSavingsFactor).toBeGreaterThan(2);
    const unmeasured = planCertifiedCascade("build", "M", ["anthropic"]);
    expect(unmeasured.certifiedRiskBounded).toBe(false);
    expect(unmeasured.conformalUcb).toBe(1);
  });
});
