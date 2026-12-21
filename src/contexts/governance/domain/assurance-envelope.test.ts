import { describe, expect, test } from "bun:test";
import {
  compileEnvelopeSoundnessSmt2,
  computeAssuranceEnvelope,
  hasProtectedPath,
  shrinkEnvelopeMidRun,
} from "./assurance-envelope";

describe("Pre-Flight Verified Assurance Envelopes — Adversarial Hardening (arXiv:2609.16302)", () => {
  test("grants AUTO_MERGE for small, reversible, high-verifier-soundness change", () => {
    const env = computeAssuranceEnvelope({
      estimatedFiles: 2,
      estimatedLocDelta: 60,
      verifierSoundnessScore: 95,
      historicalFailureRate: 0.05,
      reversible: true,
      touchesProtectedPaths: false,
      candidatePaths: ["src/contexts/delivery/domain/budget.ts"],
    });
    expect(env.ceiling).toBe("AUTO_MERGE");
    expect(env.riskScore).toBeLessThan(30);
  });

  test("ADVERSARIAL: blocks path-traversal, backslash, URL-encoded %2e%2e, and absolute paths", () => {
    const attacks = [
      "src/contexts/delivery/../../../.github/workflows/ci.yml",
      "src\\contexts\\governance\\domain\\reference-monitor.ts",
      "src/%2e%2e/tools/arch/f10-fence-check.ts",
      "../../etc/passwd",
      "/etc/shadow",
      "./CONFIG/AGENT-PERMISSIONS.JSON",
    ];
    for (const attack of attacks) {
      expect(hasProtectedPath([attack])).toBe(true);
      const env = computeAssuranceEnvelope({
        estimatedFiles: 1,
        estimatedLocDelta: 5,
        verifierSoundnessScore: 100,
        historicalFailureRate: 0,
        reversible: true,
        touchesProtectedPaths: false,
        candidatePaths: [attack],
      });
      expect(env.ceiling).toBe("DENY");
      expect(env.riskScore).toBe(100);
    }
  });

  test("ADVERSARIAL: NaN and Infinity fail closed and NEVER grant AUTO_MERGE", () => {
    const env = computeAssuranceEnvelope({
      estimatedFiles: Number.NaN,
      estimatedLocDelta: Number.POSITIVE_INFINITY,
      verifierSoundnessScore: Number.NaN,
      historicalFailureRate: Number.NaN,
      reversible: true,
      touchesProtectedPaths: false,
    });
    expect(env.ceiling).toBe("HUMAN_COPILOT");
    expect(env.riskScore).toBe(100);
  });

  test("ADVERSARIAL: shrinkEnvelopeMidRun is strictly monotonic even on negative/NaN counts", () => {
    const order = ["AUTO_MERGE", "SHADOW_ONLY", "DRAFT_PR", "HUMAN_COPILOT", "DENY"];
    let env = computeAssuranceEnvelope({
      estimatedFiles: 2,
      estimatedLocDelta: 60,
      verifierSoundnessScore: 95,
      historicalFailureRate: 0.05,
      reversible: true,
      touchesProtectedPaths: false,
    });
    const signals = [
      {
        unexpectedFilesTouched: -5,
        flakyTestDetected: false,
        specAmbiguitySpiked: false,
        protectedPathAttempted: false,
      },
      {
        unexpectedFilesTouched: Number.NaN,
        flakyTestDetected: false,
        specAmbiguitySpiked: false,
        protectedPathAttempted: false,
      },
      {
        unexpectedFilesTouched: 2,
        flakyTestDetected: true,
        specAmbiguitySpiked: false,
        protectedPathAttempted: false,
      },
      {
        unexpectedFilesTouched: 0,
        flakyTestDetected: false,
        specAmbiguitySpiked: true,
        protectedPathAttempted: false,
      },
      {
        unexpectedFilesTouched: 0,
        flakyTestDetected: false,
        specAmbiguitySpiked: false,
        protectedPathAttempted: false,
        touchedPaths: ["src/../../.github/workflows/release.yml"],
      },
    ];
    for (const sig of signals) {
      const next = shrinkEnvelopeMidRun(env, sig);
      expect(order.indexOf(next.ceiling)).toBeGreaterThanOrEqual(order.indexOf(env.ceiling));
      expect(next.riskScore).toBeGreaterThanOrEqual(env.riskScore);
      env = next;
    }
    expect(env.ceiling).toBe("DENY");
  });

  test("compiles QF_LIA soundness theorem", () => {
    expect(compileEnvelopeSoundnessSmt2()).toContain("(set-logic QF_LIA)");
  });

  test("RED-TEAM H2: defeats double-encoding, malformed %, null bytes, protected dirs, and negative numbers", () => {
    const bypasses = [
      "%252e%252e/.github/workflows/ci.yml",
      "a/%/%2e%2e/%2e%2e/.github/workflows/ci.yml",
      ".github/workflows\0/ci.yml",
      "~/.ssh/id_rsa",
      "C:.github/workflows/ci.yml",
      ".github/workflows",
      "tools/arch",
      "src/contexts/governance",
      "src/contexts/learning/domain/ouroboros-evolver.ts",
    ];
    for (const p of bypasses) {
      expect(
        computeAssuranceEnvelope({
          estimatedFiles: 1,
          estimatedLocDelta: 10,
          verifierSoundnessScore: 100,
          historicalFailureRate: 0,
          reversible: true,
          touchesProtectedPaths: false,
          candidatePaths: [p],
        }).ceiling,
      ).toBe("DENY");
    }
    const neg = computeAssuranceEnvelope({
      estimatedFiles: -10,
      estimatedLocDelta: -500,
      verifierSoundnessScore: 95,
      historicalFailureRate: -1,
      reversible: true,
      touchesProtectedPaths: false,
    });
    expect(neg.ceiling).not.toBe("AUTO_MERGE");
    expect(neg.riskScore).toBeGreaterThanOrEqual(80);
  });
});
