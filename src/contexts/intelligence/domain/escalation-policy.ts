/**
 * Risk-Calibrated Dim-Factory Escalation Policy (Pillar 5a).
 * Pure domain (F1 — zero I/O). Scores Blast Radius x Spec Ambiguity x Proof Strength
 * to decide between zero-touch auto-merge, async post-merge notify, a crisp 30-second
 * human decision brief, or a fail-closed hard block.
 */

export type AutonomyTier = "auto_merge" | "async_notify" | "human_brief" | "hard_block";

export interface AutonomyAssessmentInput {
  readonly title: string;
  readonly filesChanged: number;
  readonly linesChanged: number;
  readonly touchesProtectedSurface: boolean;
  readonly openAmbiguities: readonly string[];
  readonly formalProofPassed: boolean;
  readonly twinReplayPassed: boolean;
  readonly refineActClean: boolean;
  readonly signedReceipt: boolean;
}

export interface HumanDecisionBrief {
  readonly headline: string;
  readonly estimatedReviewSeconds: number;
  readonly questions: readonly string[];
  readonly rollbackPlan: string;
}

export interface AutonomyDecision {
  readonly tier: AutonomyTier;
  readonly compositeRiskScore: number;
  readonly blastRadiusScore: number;
  readonly ambiguityScore: number;
  readonly proofStrengthScore: number;
  readonly reasons: readonly string[];
  readonly humanBrief?: HumanDecisionBrief;
}

function clamp100(v: number): number {
  return Math.min(100, Math.max(0, Math.round(v)));
}

function scoreBlastRadius(input: AutonomyAssessmentInput): number {
  const fileRisk = Math.min(40, Math.max(0, input.filesChanged) * 2.5);
  const locRisk = Math.min(35, Math.max(0, input.linesChanged) * 0.05);
  const surfaceRisk = input.touchesProtectedSurface ? 35 : 0;
  return clamp100(fileRisk + locRisk + surfaceRisk);
}

function scoreProofStrength(input: AutonomyAssessmentInput): number {
  let score = 0;
  if (input.refineActClean) score += 25;
  if (input.signedReceipt) score += 25;
  if (input.twinReplayPassed) score += 25;
  if (input.formalProofPassed) score += 25;
  return score;
}

function buildHumanBrief(
  input: AutonomyAssessmentInput,
  reasons: readonly string[],
): HumanDecisionBrief {
  const questions =
    input.openAmbiguities.length > 0
      ? input.openAmbiguities
      : reasons.map((r) => `Confirm acceptability: ${r}`);
  return {
    headline: `30s Decision Brief — ${input.title}`,
    estimatedReviewSeconds: Math.min(90, 20 + questions.length * 10),
    questions,
    rollbackPlan: "git revert -m 1 <merge_sha> && shipwright sre mitigate --auto",
  };
}

function collectReasons(
  input: AutonomyAssessmentInput,
  blastRadiusScore: number,
  proofStrengthScore: number,
): string[] {
  const reasons: string[] = [];
  if (!input.refineActClean) reasons.push("RefineAct runtime safety guard flagged a violation");
  if (input.touchesProtectedSurface && !input.formalProofPassed) {
    reasons.push("Protected surface modified without formal Z3/Rattle proof");
  }
  if (input.openAmbiguities.length > 0) {
    reasons.push(`${input.openAmbiguities.length} unresolved spec ambiguity item(s)`);
  }
  if (blastRadiusScore >= 60) {
    reasons.push(`High blast radius (${input.filesChanged} files, ${input.linesChanged} LOC)`);
  }
  if (proofStrengthScore >= 75)
    reasons.push(`Strong verification proof (${proofStrengthScore}/100)`);
  return reasons;
}

export function assessAutonomyDecision(input: AutonomyAssessmentInput): AutonomyDecision {
  const blastRadiusScore = scoreBlastRadius(input);
  const ambiguityScore = clamp100(input.openAmbiguities.length * 35);
  const proofStrengthScore = scoreProofStrength(input);
  const compositeRiskScore = clamp100(
    blastRadiusScore * 0.6 + ambiguityScore * 0.55 - proofStrengthScore * 0.35 + 15,
  );
  const reasons = collectReasons(input, blastRadiusScore, proofStrengthScore);
  let tier: AutonomyTier = "auto_merge";
  if (!input.refineActClean || (input.touchesProtectedSurface && !input.formalProofPassed)) {
    tier = "hard_block";
  } else if (input.openAmbiguities.length > 0 || compositeRiskScore >= 55) {
    tier = "human_brief";
  } else if (compositeRiskScore >= 25 || !input.signedReceipt) {
    tier = "async_notify";
  }
  return {
    tier,
    compositeRiskScore,
    blastRadiusScore,
    ambiguityScore,
    proofStrengthScore,
    reasons,
    ...(tier === "human_brief" ? { humanBrief: buildHumanBrief(input, reasons) } : {}),
  };
}

export function renderAutonomyDecision(d: AutonomyDecision): string {
  const lines = [
    `Dim-Factory Decision: ${d.tier.toUpperCase()} (risk=${d.compositeRiskScore}/100, blast=${d.blastRadiusScore}, ambiguity=${d.ambiguityScore}, proof=${d.proofStrengthScore})`,
  ];
  for (const r of d.reasons) lines.push(`  - ${r}`);
  if (d.humanBrief) {
    lines.push(`  ${d.humanBrief.headline} (~${d.humanBrief.estimatedReviewSeconds}s)`);
    for (const q of d.humanBrief.questions) lines.push(`    ? ${q}`);
    lines.push(`    Rollback: ${d.humanBrief.rollbackPlan}`);
  }
  return lines.join("\n");
}
