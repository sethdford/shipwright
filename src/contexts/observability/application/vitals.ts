import { runProgress } from "../domain/run-progress";
import { formatIsoUtcSeconds } from "../domain/status";
import {
  type BudgetTrajectory,
  computeBudgetScore,
  computeBudgetTrajectory,
  computeConvergence,
  computeErrorMaturity,
  computeHealthScore,
  computeHealthVerdict,
  computeMomentum,
  type ProgressRecord,
  parseVitalsPipelineState,
  recommendedActionFor,
  type VitalsReport,
  type VitalsWeights,
} from "../domain/vitals";
import type { VitalsRequest } from "../domain/vitals-args";
import { renderVitalsDashboard } from "../domain/vitals-render";
import type { VitalsStore } from "../ports";

function utcTodayStartEpochSec(now: Date): number {
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
}

async function loadVitalsInputs(store: VitalsStore, request: VitalsRequest, now: Date) {
  const stateFile = request.stateFile ?? store.defaultStateFile;
  const artifactsDir = request.artifactsDir ?? store.defaultArtifactsDir;
  const todayEpoch = utcTodayStartEpochSec(now);
  const [stateMd, budgetCfg, todaySpent, avgStageCost, events, logged] = await Promise.all([
    store.readPipelineState(stateFile),
    store.readBudgetConfig(),
    store.readTodaySpendUsd(todayEpoch),
    store.readAverageStageCostUsd(),
    store.readRunEvents(),
    store.readErrorStats(`${artifactsDir}/error-log.jsonl`),
  ]);
  const inFile = parseVitalsPipelineState(stateMd);
  const wanted = { runId: inFile.runId, issue: request.issueNum };
  const run = runProgress(events, wanted, now, store.errorSignature);
  const { stage, iteration, elapsed, issue, status } = run ?? inFile;
  const told = run?.errors ?? { total: 0, unique: 0 };
  const errors = { total: told.total + logged.total, unique: told.unique + logged.unique };
  return {
    hasRun: run !== null || (stateMd !== null && !request.issueNum) || logged.total > 0,
    pipeline: { stage, iteration, elapsed, issue: request.issueNum || issue, status },
    progress: run?.progress ?? null,
    errors,
    budgetCfg,
    todaySpent,
    avgStageCost,
  };
}

type VitalsInputs = Awaited<ReturnType<typeof loadVitalsInputs>>;

function computeSignals(
  data: VitalsInputs,
  progress: ProgressRecord | null,
): VitalsReport["signals"] {
  return {
    momentum: computeMomentum(progress),
    convergence: computeConvergence(data.errors.total, progress),
    budget: computeBudgetScore(data.budgetCfg, data.todaySpent),
    error_maturity: computeErrorMaturity(data.errors.total, data.errors.unique),
  };
}

/** The score one step earlier. Null for a run that has just begun. */
function scoreBefore(data: VitalsInputs, weights: VitalsWeights): number | null {
  const snapshots = data.progress?.snapshots ?? [];
  if (snapshots.length < 2) return null;
  const before = { snapshots: snapshots.slice(0, -1), no_progress_count: 0 };
  return computeHealthScore(computeSignals(data, before), weights);
}

function assembleVitalsReport(
  data: VitalsInputs,
  weights: VitalsWeights,
  now: Date,
): { readonly report: VitalsReport; readonly budgetTrajectory: BudgetTrajectory } {
  const { budgetCfg, todaySpent, pipeline, errors } = data;
  const signals = computeSignals(data, data.progress);
  const healthScore = computeHealthScore(signals, weights);
  const prevScore = scoreBefore(data, weights);
  const verdict = computeHealthVerdict(healthScore, prevScore);
  const remaining =
    budgetCfg?.enabled && budgetCfg.dailyBudgetUsd > 0
      ? (budgetCfg.dailyBudgetUsd - todaySpent).toFixed(2)
      : "unlimited";
  const report: VitalsReport = {
    health_score: healthScore,
    verdict,
    recommended_action: recommendedActionFor(verdict),
    signals,
    pipeline,
    budget: { remaining, today_spent: budgetCfg?.enabled ? String(todaySpent) : "0.00" },
    errors,
    prev_score: prevScore,
    ts: formatIsoUtcSeconds(now),
  };
  return {
    report,
    budgetTrajectory: computeBudgetTrajectory(
      budgetCfg,
      todaySpent,
      data.avgStageCost,
      pipeline.stage,
    ),
  };
}

export async function computeVitalsReport(
  store: VitalsStore,
  request: VitalsRequest,
  weights: VitalsWeights,
): Promise<{
  readonly report: VitalsReport;
  readonly budgetTrajectory: BudgetTrajectory;
  readonly hasRun: boolean;
}> {
  const now = store.now();
  const data = await loadVitalsInputs(store, request, now);
  const built = assembleVitalsReport(data, weights, now);
  return { ...built, hasRun: data.hasRun };
}

/** The report as text, or null when there is no pipeline run to score. */
export async function runVitals(
  store: VitalsStore,
  request: VitalsRequest,
  weights: VitalsWeights,
): Promise<string | null> {
  const { report, budgetTrajectory, hasRun } = await computeVitalsReport(store, request, weights);
  if (!hasRun && request.mode !== "budget") return null;
  switch (request.mode) {
    case "json":
      return JSON.stringify(report, null, 2);
    case "score":
      return String(report.health_score);
    case "verdict":
      return report.verdict;
    case "budget":
      return budgetTrajectory;
    case "dashboard":
      return renderVitalsDashboard(report, budgetTrajectory);
  }
}
