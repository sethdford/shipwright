import { describe, expect, test } from "bun:test";
import {
  effectiveIndependentJudges,
  evaluateBftSpecGuard,
  evaluateSlashingEconomics,
} from "./bft-specguard";

describe("BFT-SpecGuard (SwarmBFT.lean)", () => {
  test("effectiveIndependentJudges collapses correlated LLM peer juries", () => {
    // 10 independent judges (rho=0) -> N_eff = 10
    expect(effectiveIndependentJudges(10, 0)).toBe(10);
    // 10 identical judges (rho=1) -> N_eff = 1
    expect(effectiveIndependentJudges(10, 1)).toBe(1);
    // 10 correlated judges (rho=0.7) -> 10 / (1 + 9*0.7) = 1.3699
    expect(effectiveIndependentJudges(10, 0.7)).toBeCloseTo(1.3699, 3);
  });

  test("asymmetric 1-honest-deterministic-verifier vetoes even 100% LLM approval", () => {
    const llmVotes = Array.from({ length: 10 }, (_, i) => ({
      judgeId: `llm-${i}`,
      approve: true,
    }));
    const res = evaluateBftSpecGuard({
      deterministicChecks: [
        { name: "spec-lock", passed: true },
        { name: "z3-vacuity", passed: false, detail: "unsatisfiable @requires" },
      ],
      llmVotes,
      judgeCorrelationRho: 0.7,
    });
    expect(res.verdict).toBe("vetoed");
    expect(res.deterministicVetoedBy).toEqual(["z3-vacuity"]);
    expect(res.rawLlmApprovalRatio).toBe(1);
    expect(res.effectiveIndependentJudges).toBeLessThan(2);
    expect(res.asymmetricVerifierActive).toBe(true);
  });

  test("approves when deterministic checks pass and LLM jury clears threshold", () => {
    const res = evaluateBftSpecGuard({
      deterministicChecks: [
        { name: "spec-lock", passed: true },
        { name: "z3-prove", passed: true },
      ],
      llmVotes: [
        { judgeId: "a", approve: true },
        { judgeId: "b", approve: true },
        { judgeId: "c", approve: false },
      ],
      approvalThreshold: 0.65,
    });
    expect(res.verdict).toBe("approved");
    expect(res.deterministicVetoedBy).toEqual([]);
  });

  test("rejects when deterministic checks pass but LLM jury falls below threshold", () => {
    const res = evaluateBftSpecGuard({
      deterministicChecks: [{ name: "z3-prove", passed: true }],
      llmVotes: [
        { judgeId: "a", approve: true },
        { judgeId: "b", approve: false },
        { judgeId: "c", approve: false },
      ],
    });
    expect(res.verdict).toBe("rejected");
  });

  test("slashing economics verifies negative-EV deterrence condition R < S * p_detect", () => {
    const deterred = evaluateSlashingEconomics(10, 0.5, 35);
    expect(deterred.negativeEvDeterred).toBe(true);
    expect(deterred.expectedCheatEv).toBe(-7.5);
    expect(deterred.minSlashPenalty).toBe(21);

    const underPenalized = evaluateSlashingEconomics(10, 0.25, 40);
    // Boundary R == S * p_detect (10 == 10) is NOT strictly negative EV
    expect(underPenalized.negativeEvDeterred).toBe(false);
    expect(underPenalized.expectedCheatEv).toBe(0);
    expect(underPenalized.minSlashPenalty).toBe(41);
  });
});
