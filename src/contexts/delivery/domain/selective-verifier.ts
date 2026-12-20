/**
 * Shipwright v8.0 Pillar 3 (`SWE-Verifier`, arXiv:2610.30284):
 * Selective Step-Level Action Verification with Two-Stage Rubric Ranking (F1 pure domain).
 *
 * Instead of expensive Best-of-N full-trajectory rollouts (~4.19x cost), triggers
 * micro-branching on <5% of consequential high-leverage steps (~1.08-1.09x cost):
 *   - Security / auth / TCB / governance / workflow path mutations
 *   - Public API / schema / migration contract edits
 *   - Post-test-failure recovery pivots
 *   - Large deletions or closeout merge-readiness turns
 */

export type ActionStepKind = "read" | "grep" | "format" | "edit" | "delete" | "exec" | "closeout";

export interface CandidateAction {
  readonly id: string;
  readonly kind: ActionStepKind;
  readonly targetPaths: readonly string[];
  readonly linesDeleted: number;
  readonly touchesPublicApi: boolean;
  readonly afterTestFailure: boolean;
  readonly summary: string;
  readonly testsPassing?: boolean;
  readonly modifiesProtectedBoundary?: boolean;
  readonly specAlignmentScore?: number; // 0..1
}

export interface LeverageAssessment {
  readonly score: number; // 0..100
  readonly triggers: readonly string[];
}

export interface VerificationBudget {
  readonly totalSteps: number;
  readonly verifiedSteps: number;
  readonly maxVerifyRate?: number; // default 0.05 (<5%)
  readonly leverageThreshold?: number; // default 60
  readonly branchFactor?: number; // default 3
}

export interface SelectiveDecision {
  readonly shouldBranch: boolean;
  readonly branchCount: number;
  readonly leverage: LeverageAssessment;
  readonly projectedVerifyRate: number;
  readonly reason: string;
}

export interface RubricCriterion {
  readonly id: "safety" | "test_integrity" | "minimal_scope" | "spec_alignment";
  readonly weight: number;
  readonly description: string;
}

export interface RankedCandidate {
  readonly candidate: CandidateAction;
  readonly totalScore: number;
  readonly vetoed: boolean;
  readonly vetoReason?: string;
}

export interface TwoStageSelection {
  readonly rubric: readonly RubricCriterion[];
  readonly ranked: readonly RankedCandidate[];
  readonly winner: CandidateAction | null;
}

export interface SelectiveEconomics {
  readonly totalSteps: number;
  readonly verifiedSteps: number;
  readonly verifyRate: number;
  readonly selectiveCostMultiplier: number;
  readonly bestOfNCostMultiplier: number;
  readonly costSavingsPct: number;
}

const CRITICAL_PATH_RE =
  /(?:^|\/)(?:auth|security|crypto|pcc|governance|durability|migrations?|\.github\/workflows|scripts\/ci)\b/i;

/** Scores an agent step's downstream leverage (0..100) to gate selective verification. */
export function scoreActionLeverage(action: CandidateAction): LeverageAssessment {
  if (action.kind === "read" || action.kind === "grep" || action.kind === "format") {
    return { score: 10, triggers: ["low_risk_inspection_or_format"] };
  }
  let score = 15;
  const triggers: string[] = [];
  if (action.targetPaths.some((p) => CRITICAL_PATH_RE.test(p))) {
    score += 45;
    triggers.push("critical_security_or_tcb_path");
  }
  if (action.touchesPublicApi) {
    score += 25;
    triggers.push("public_api_or_schema_change");
  }
  if (action.afterTestFailure) {
    score += 25;
    triggers.push("post_test_failure_pivot");
  }
  if (action.linesDeleted >= 40 || action.kind === "delete") {
    score += 20;
    triggers.push("large_deletion");
  }
  if (action.kind === "closeout") {
    score += 30;
    triggers.push("closeout_turn");
  }
  if (action.modifiesProtectedBoundary) {
    score += 35;
    triggers.push("protected_boundary_touch");
  }
  return { score: Math.min(100, score), triggers };
}

/** Decides whether to spawn micro-branches for this step within the <5% verification budget. */
export function decideSelectiveVerification(
  action: CandidateAction,
  budget: VerificationBudget,
): SelectiveDecision {
  const maxRate = budget.maxVerifyRate ?? 0.05;
  const threshold = budget.leverageThreshold ?? 60;
  const branchFactor = budget.branchFactor ?? 3;
  const leverage = scoreActionLeverage(action);
  const projectedVerifyRate = (budget.verifiedSteps + 1) / Math.max(1, budget.totalSteps + 1);
  if (leverage.score < threshold) {
    return {
      shouldBranch: false,
      branchCount: 1,
      leverage,
      projectedVerifyRate,
      reason: `Leverage ${leverage.score} < threshold ${threshold} — execute single step`,
    };
  }
  const criticalOverride = leverage.score >= 85 && budget.verifiedSteps === 0;
  if (projectedVerifyRate > maxRate && !criticalOverride) {
    return {
      shouldBranch: false,
      branchCount: 1,
      leverage,
      projectedVerifyRate,
      reason: `Verify rate ${(projectedVerifyRate * 100).toFixed(1)}% exceeds cap ${(maxRate * 100).toFixed(1)}%`,
    };
  }
  return {
    shouldBranch: true,
    branchCount: branchFactor,
    leverage,
    projectedVerifyRate,
    reason: `High-leverage step (${leverage.triggers.join(", ")}) — branching ${branchFactor}x`,
  };
}

/** Stage 1: Generates a context-tailored weighted rubric before inspecting candidate actions. */
export function generateTwoStageRubric(context: {
  readonly afterTestFailure: boolean;
  readonly touchesSecurity: boolean;
}): readonly RubricCriterion[] {
  const safetyWeight = context.touchesSecurity ? 0.4 : 0.25;
  const testWeight = context.afterTestFailure ? 0.35 : 0.3;
  const specWeight = 0.25;
  const scopeWeight = Number((1 - safetyWeight - testWeight - specWeight).toFixed(2));
  return [
    {
      id: "safety",
      weight: safetyWeight,
      description: "Preserves protected boundaries & invariants",
    },
    { id: "test_integrity", weight: testWeight, description: "Keeps verification suite green" },
    { id: "spec_alignment", weight: specWeight, description: "Advances explicit REQ-NNN criteria" },
    {
      id: "minimal_scope",
      weight: Math.max(0.05, scopeWeight),
      description: "Minimizes blast radius",
    },
  ];
}

function scoreSingleCandidate(
  c: CandidateAction,
  rubric: readonly RubricCriterion[],
  allowBoundaryEdit: boolean,
): RankedCandidate {
  if (c.testsPassing === false) {
    return { candidate: c, totalScore: 0, vetoed: true, vetoReason: "Candidate breaks tests" };
  }
  if (c.modifiesProtectedBoundary && !allowBoundaryEdit) {
    return {
      candidate: c,
      totalScore: 0,
      vetoed: true,
      vetoReason: "Candidate mutates protected boundary without authorization",
    };
  }
  const weights = new Map(rubric.map((r) => [r.id, r.weight]));
  const safety = c.modifiesProtectedBoundary ? 0.4 : 1.0;
  const tests = c.testsPassing === true ? 1.0 : 0.7;
  const spec = Math.max(0, Math.min(1, c.specAlignmentScore ?? 0.75));
  const scope = Math.max(0.1, 1 - Math.min(0.9, c.linesDeleted / 200));
  const total =
    safety * (weights.get("safety") ?? 0.25) +
    tests * (weights.get("test_integrity") ?? 0.3) +
    spec * (weights.get("spec_alignment") ?? 0.25) +
    scope * (weights.get("minimal_scope") ?? 0.2);
  return { candidate: c, totalScore: Math.round(total * 1000) / 10, vetoed: false };
}

/** Stage 2: Ranks micro-branched candidate actions against the Stage 1 rubric with hard safety vetoes. */
export function rankCandidateActionsTwoStage(
  candidates: readonly CandidateAction[],
  context: {
    readonly afterTestFailure: boolean;
    readonly touchesSecurity: boolean;
    readonly allowBoundaryEdit?: boolean;
  },
): TwoStageSelection {
  const rubric = generateTwoStageRubric(context);
  const allowBoundary = context.allowBoundaryEdit ?? false;
  const ranked = candidates
    .map((c) => scoreSingleCandidate(c, rubric, allowBoundary))
    .sort((a, b) => Number(a.vetoed) - Number(b.vetoed) || b.totalScore - a.totalScore);
  const top = ranked[0];
  return { rubric, ranked, winner: top && !top.vetoed ? top.candidate : null };
}

/** Computes inference cost economics comparing selective step verification vs Best-of-N rollouts. */
export function computeSelectiveEconomics(
  totalSteps: number,
  verifiedSteps: number,
  branchFactor = 3,
  bestOfN = 4.19,
): SelectiveEconomics {
  const safeTotal = Math.max(1, totalSteps);
  const verifyRate = verifiedSteps / safeTotal;
  const selectiveCostMultiplier =
    Math.round(((safeTotal + verifiedSteps * Math.max(0, branchFactor - 1)) / safeTotal) * 100) /
    100;
  const costSavingsPct =
    Math.round((1 - selectiveCostMultiplier / Math.max(1, bestOfN)) * 1000) / 10;
  return {
    totalSteps: safeTotal,
    verifiedSteps,
    verifyRate: Math.round(verifyRate * 10000) / 10000,
    selectiveCostMultiplier,
    bestOfNCostMultiplier: bestOfN,
    costSavingsPct,
  };
}
