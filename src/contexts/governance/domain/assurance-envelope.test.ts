import { describe, expect, test } from "bun:test";
import {
  compileEnvelopeSoundnessSmt2,
  computeAssuranceEnvelope,
  shrinkEnvelopeMidRun,
} from "./assurance-envelope";

describe("Pre-Flight Verified Assurance Envelopes (arXiv:2609.16302)", () => {
  test("grants AUTO_MERGE for small, reversible, high-verifier-soundness change", () => {
    const env = computeAssuranceEnvelope({
      estimatedFiles: 2,
      estimatedLocDelta: 60,
      verifierSoundnessScore: 95,
      historicalFailureRate: 0.05,
      reversible: true,
      touchesProtectedPaths: false,
    });
    expect(env.ceiling).toBe("AUTO_MERGE");
    expect(env.riskScore).toBeLessThan(30);
    expect(env.maxFiles).toBe(3);
  });

  test("denies any change requesting protected paths", () => {
    const env = computeAssuranceEnvelope({
      estimatedFiles: 1,
      estimatedLocDelta: 5,
      verifierSoundnessScore: 100,
      historicalFailureRate: 0,
      reversible: true,
      touchesProtectedPaths: true,
    });
    expect(env.ceiling).toBe("DENY");
    expect(env.riskScore).toBe(100);
    expect(env.maxFiles).toBe(0);
  });

  test("forces HUMAN_COPILOT when verifier soundness is below 50", () => {
    const env = computeAssuranceEnvelope({
      estimatedFiles: 2,
      estimatedLocDelta: 50,
      verifierSoundnessScore: 40,
      historicalFailureRate: 0.1,
      reversible: true,
      touchesProtectedPaths: false,
    });
    expect(env.ceiling).toBe("HUMAN_COPILOT");
    expect(env.requiredProofDepth).toBe("human_review");
  });

  test("shrinkEnvelopeMidRun monotonically tightens ceiling on anomalies and denies protected attempts", () => {
    const base = computeAssuranceEnvelope({
      estimatedFiles: 2,
      estimatedLocDelta: 60,
      verifierSoundnessScore: 95,
      historicalFailureRate: 0.05,
      reversible: true,
      touchesProtectedPaths: false,
    });
    const tightened = shrinkEnvelopeMidRun(base, {
      unexpectedFilesTouched: 3,
      flakyTestDetected: true,
      specAmbiguitySpiked: false,
      protectedPathAttempted: false,
    });
    expect(tightened.ceiling).toBe("DRAFT_PR");
    expect(tightened.riskScore).toBeGreaterThan(base.riskScore);

    const denied = shrinkEnvelopeMidRun(tightened, {
      unexpectedFilesTouched: 0,
      flakyTestDetected: false,
      specAmbiguitySpiked: false,
      protectedPathAttempted: true,
    });
    expect(denied.ceiling).toBe("DENY");
  });

  test("compiles QF_LIA soundness theorem", () => {
    const smt = compileEnvelopeSoundnessSmt2();
    expect(smt).toContain("(set-logic QF_LIA)");
    expect(smt).toContain("(check-sat)");
  });
});
