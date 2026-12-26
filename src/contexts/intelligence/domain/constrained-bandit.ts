/**
 * Moonshot 12 (ADR-0073): Online Constrained-Bandit Model Router.
 *
 * Fail-closed validation of policy and arm telemetry (rejecting NaN, negative confidenceZ,
 * zero surviving merges, negative costs, or escapedDefects > runs) before optimizing cost
 * subject to a hard UCB defect-escape safety ceiling.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface ModelArmTelemetry {
  readonly modelAlias: string;
  readonly runs: number;
  readonly mergedSurvived: number;
  readonly escapedDefects: number;
  readonly avgCostUsd: number;
  readonly avgLatencyMs: number;
}

export interface BanditRoutingPolicy {
  readonly maxEscapeRate: number;
  readonly minRunsForTrust: number;
  readonly confidenceZ: number;
  readonly fallbackSafeModel: string;
}

export interface ArmEvaluation {
  readonly modelAlias: string;
  readonly empiricalEscapeRate: number;
  readonly escapeRateUcb: number;
  readonly survivalRate: number;
  readonly safe: boolean;
  readonly objectiveCost: number;
  readonly exclusionReason: string | null;
}

export interface BanditRouteDecision {
  readonly schema: "constrained-bandit-route-v1";
  readonly selectedModel: string;
  readonly usedFallback: boolean;
  readonly evaluatedArms: readonly ArmEvaluation[];
  readonly decisionDigest: string;
}

function escapeUcb(escaped: number, runs: number, z: number): number {
  if (
    !Number.isFinite(escaped) ||
    !Number.isFinite(runs) ||
    !Number.isFinite(z) ||
    runs <= 0 ||
    z < 0
  ) {
    return 1.0;
  }
  const p = Math.min(1, Math.max(0, escaped / runs));
  const rad = z * Math.sqrt((p * (1 - p) + 0.01) / runs);
  return Math.min(1, p + rad);
}

function isPolicyValid(p: BanditRoutingPolicy): boolean {
  return (
    Number.isFinite(p.maxEscapeRate) &&
    p.maxEscapeRate >= 0 &&
    p.maxEscapeRate <= 1 &&
    Number.isFinite(p.minRunsForTrust) &&
    p.minRunsForTrust >= 1 &&
    Number.isFinite(p.confidenceZ) &&
    p.confidenceZ >= 0
  );
}

function isArmTelemetryValid(arm: ModelArmTelemetry): boolean {
  return (
    Number.isFinite(arm.runs) &&
    Number.isFinite(arm.mergedSurvived) &&
    Number.isFinite(arm.escapedDefects) &&
    Number.isFinite(arm.avgCostUsd) &&
    arm.runs > 0 &&
    arm.escapedDefects >= 0 &&
    arm.escapedDefects <= arm.runs &&
    arm.mergedSurvived >= 0 &&
    arm.mergedSurvived <= arm.runs &&
    arm.avgCostUsd >= 0
  );
}

function evaluateArm(arm: ModelArmTelemetry, policy: BanditRoutingPolicy): ArmEvaluation {
  if (!isArmTelemetryValid(arm)) {
    return {
      modelAlias: arm.modelAlias,
      empiricalEscapeRate: 1,
      escapeRateUcb: 1,
      survivalRate: 0,
      safe: false,
      objectiveCost: 999999,
      exclusionReason: "invalid or non-finite telemetry",
    };
  }
  const empirical = arm.escapedDefects / arm.runs;
  const ucb = escapeUcb(arm.escapedDefects, arm.runs, policy.confidenceZ);
  const survival = arm.mergedSurvived / arm.runs;
  let exclusionReason: string | null = null;
  if (arm.runs < policy.minRunsForTrust)
    exclusionReason = `insufficient telemetry (${arm.runs} < ${policy.minRunsForTrust})`;
  else if (arm.mergedSurvived <= 0) exclusionReason = "zero surviving merges";
  else if (ucb > policy.maxEscapeRate)
    exclusionReason = `escape UCB ${(ucb * 100).toFixed(1)}% exceeds ceiling`;
  const cost = survival > 0 ? arm.avgCostUsd / survival : 999999;
  return {
    modelAlias: arm.modelAlias,
    empiricalEscapeRate: Number(empirical.toFixed(4)),
    escapeRateUcb: Number(ucb.toFixed(4)),
    survivalRate: Number(survival.toFixed(4)),
    safe: exclusionReason === null,
    objectiveCost: Number.isFinite(cost) ? Number(cost.toFixed(6)) : 999999,
    exclusionReason,
  };
}

export function routeWithConstrainedBandit(
  arms: readonly ModelArmTelemetry[],
  policy: BanditRoutingPolicy,
): BanditRouteDecision {
  if (!isPolicyValid(policy)) {
    return {
      schema: "constrained-bandit-route-v1",
      selectedModel: policy.fallbackSafeModel,
      usedFallback: true,
      evaluatedArms: [],
      decisionDigest: sha256Hex(JSON.stringify(["invalid-policy", policy.fallbackSafeModel])),
    };
  }
  const evaluated = arms.map((arm) => evaluateArm(arm, policy));
  const chosen = evaluated
    .filter((a) => a.safe)
    .sort((a, b) => a.objectiveCost - b.objectiveCost)[0];
  const selectedModel = chosen ? chosen.modelAlias : policy.fallbackSafeModel;
  const usedFallback = !chosen;
  return {
    schema: "constrained-bandit-route-v1",
    selectedModel,
    usedFallback,
    evaluatedArms: evaluated,
    decisionDigest: sha256Hex(JSON.stringify([selectedModel, usedFallback, evaluated])),
  };
}
