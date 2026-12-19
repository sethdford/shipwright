import { describe, expect, test } from "bun:test";
import {
  guardCurriculumDrift,
  renderSelfPlayReport,
  runSelfPlaySession,
  type SelfPlayEvaluator,
  synthesizeChallenge,
} from "./self-play";

describe("SAGE 4-Agent Adversarial Self-Play", () => {
  test("synthesizes domain-specific adversarial challenges with clamped difficulty", () => {
    const ch = synthesizeChallenge("security", 15, 1);
    expect(ch.difficulty).toBe(10);
    expect(ch.domain).toBe("security");
    expect(ch.targetInvariant).toBeTruthy();
  });

  test("curriculum drift guard raises, lowers, and clamps difficulty properly", () => {
    expect(guardCurriculumDrift([true, true, true, true], 5).recommendedNextDifficulty).toBe(6);
    expect(guardCurriculumDrift([false, false, false, false], 5).recommendedNextDifficulty).toBe(4);
    const clampedTop = guardCurriculumDrift([true, true, true, true], 10);
    expect(clampedTop.recommendedNextDifficulty).toBe(10);
    expect(clampedTop.driftClamped).toBe(true);
    expect(guardCurriculumDrift([true, false, true, false], 5).status).toBe("healthy");
  });

  test("executes multi-round grounded self-play using injected evaluator (no synthetic modulo)", async () => {
    const calls: string[] = [];
    const evaluator: SelfPlayEvaluator = (ch, round) => {
      calls.push(`${round}:${ch.failureSignature}`);
      const passed = round !== 2;
      return {
        evidenceKind: "refineact",
        solverSummary: `Evaluated ${ch.failureSignature}`,
        passed,
        criticReason: passed ? "real verifier matched" : "real verifier detected gap",
      };
    };
    const report = await runSelfPlaySession("governance", 5, 4, evaluator);
    expect(calls).toHaveLength(4);
    expect(report.roundsExecuted).toBe(4);
    expect(report.passedRounds).toBe(3);
    expect(report.passRatePct).toBe(75);
    expect(report.rounds[1]?.criticVerdict).toBe("reject");
    expect(renderSelfPlayReport(report)).toContain("[refineact]");
  });
});
