import { describe, expect, test } from "bun:test";
import {
  guardCurriculumDrift,
  renderSelfPlayReport,
  runSelfPlaySession,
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

  test("executes multi-round 4-agent self-play session and renders summary", () => {
    const report = runSelfPlaySession("governance", 5, 4);
    expect(report.roundsExecuted).toBe(4);
    expect(report.rounds).toHaveLength(4);
    expect(renderSelfPlayReport(report)).toContain(
      "Shipwright SAGE 4-Agent Self-Play [governance]",
    );
  });
});
