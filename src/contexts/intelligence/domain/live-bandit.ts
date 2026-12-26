/**
 * Project Groundtruth (v20.0 M20.2): Live Closed-Loop Contextual Bandit Bridge.
 *
 * Bridges durable run outcomes + persisted `template-weights.json` / `mgm-archive.json`
 * directly into M12 `routeWithConstrainedBandit` so learning artifacts actually govern routing.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import {
  type BanditRouteDecision,
  type BanditRoutingPolicy,
  type ModelArmTelemetry,
  routeWithConstrainedBandit,
} from "./constrained-bandit";

export interface HistoricalRunOutcome {
  readonly modelAlias: string;
  readonly template?: string;
  readonly merged: boolean;
  readonly escapedDefect: boolean;
  readonly costUsd: number;
  readonly durationMs: number;
}

export interface PersistedLearningWeights {
  readonly templateWeights?: Readonly<Record<string, number>>;
  readonly modelPriorBonus?: Readonly<Record<string, number>>;
}

export interface LiveBanditRecommendation {
  readonly decision: BanditRouteDecision;
  readonly arms: readonly ModelArmTelemetry[];
  readonly explorationArm: string | null;
  readonly appliedWeightKeys: readonly string[];
}

export function aggregateRunOutcomesToArms(
  outcomes: readonly HistoricalRunOutcome[],
  weights?: PersistedLearningWeights,
): ModelArmTelemetry[] {
  const byModel = new Map<
    string,
    { runs: number; merged: number; escaped: number; costSum: number; durSum: number }
  >();
  for (const o of outcomes) {
    if (!o.modelAlias.trim()) continue;
    const prev = byModel.get(o.modelAlias) ?? {
      runs: 0,
      merged: 0,
      escaped: 0,
      costSum: 0,
      durSum: 0,
    };
    const bonus = Math.max(0.25, weights?.modelPriorBonus?.[o.modelAlias] ?? 1);
    const effCost = Math.max(0.001, (Number.isFinite(o.costUsd) ? o.costUsd : 0) / bonus);
    const dur = Number.isFinite(o.durationMs) ? Math.max(0, o.durationMs) : 0;
    byModel.set(o.modelAlias, {
      runs: prev.runs + 1,
      merged: prev.merged + (o.merged ? 1 : 0),
      escaped: prev.escaped + (o.escapedDefect ? 1 : 0),
      costSum: prev.costSum + effCost,
      durSum: prev.durSum + dur,
    });
  }
  return [...byModel.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([modelAlias, s]) => ({
      modelAlias,
      runs: s.runs,
      mergedSurvived: s.merged,
      escapedDefects: s.escaped,
      avgCostUsd: Number((s.costSum / Math.max(1, s.runs)).toFixed(4)),
      avgLatencyMs: Math.round(s.durSum / Math.max(1, s.runs)),
    }));
}

export function recommendLiveModelRoute(
  outcomes: readonly HistoricalRunOutcome[],
  policy: BanditRoutingPolicy,
  weights?: PersistedLearningWeights,
): LiveBanditRecommendation {
  const arms = aggregateRunOutcomesToArms(outcomes, weights);
  const decision = routeWithConstrainedBandit(arms, policy);
  const underSampled = arms
    .filter((a) => a.runs < policy.minRunsForTrust && a.escapedDefects === 0)
    .sort((a, b) => a.runs - b.runs)[0];
  const appliedWeightKeys = [
    ...Object.keys(weights?.templateWeights ?? {}),
    ...Object.keys(weights?.modelPriorBonus ?? {}),
  ].sort(byCodeUnit);
  return {
    decision,
    arms,
    explorationArm: underSampled ? underSampled.modelAlias : null,
    appliedWeightKeys,
  };
}
