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
  const [stateMd, budgetCfg, todaySpent, avgStageCost, diffLines] = await Promise.all([
    store.readPipelineState(stateFile),
    store.readBudgetConfig(),
    store.readTodaySpendUsd(todayEpoch),
    store.readAverageStageCostUsd(),
    store.readGitDiffInsertions(),
  ]);
  const parsed = parseVitalsPipelineState(stateMd);
  const issueNum = request.issueNum || parsed.issue;
  const [progress, errors] = await Promise.all([
    issueNum ? store.readProgress(issueNum) : Promise.resolve(null),
    store.readErrorStats(`${artifactsDir}/error-log.jsonl`),
  ]);
  const hasRun = stateMd !== null || progress !== null || errors.total > 0;
  return {
    hasRun,
    parsed,
    issueNum,
    progress,
    errors,
    budgetCfg,
    todaySpent,
    avgStageCost,
    diffLines,
  };
}

type VitalsInputs = Awaited<ReturnType<typeof loadVitalsInputs>>;

function computeSignals(data: VitalsInputs): VitalsReport["signals"] {
  return {
    momentum: computeMomentum(
      data.progress,
      data.parsed.stage,
      data.parsed.iteration,
      data.diffLines,
    ),
    convergence: computeConvergence(data.errors.total, data.progress),
    budget: computeBudgetScore(data.budgetCfg, data.todaySpent),
    error_maturity: computeErrorMaturity(data.errors.total, data.errors.unique),
  };
}

function assembleVitalsReport(
  data: VitalsInputs,
  weights: VitalsWeights,
  now: Date,
): { readonly report: VitalsReport; readonly budgetTrajectory: BudgetTrajectory } {
  const signals = computeSignals(data);
  const healthScore = computeHealthScore(signals, weights);
  const prevScore = data.progress?.last_health_score ?? null;
  const verdict = computeHealthVerdict(healthScore, prevScore);
  const remaining =
    data.budgetCfg?.enabled && data.budgetCfg.dailyBudgetUsd > 0
      ? (data.budgetCfg.dailyBudgetUsd - data.todaySpent).toFixed(2)
      : "unlimited";
  const report: VitalsReport = {
    health_score: healthScore,
    verdict,
    recommended_action: recommendedActionFor(verdict),
    signals,
    pipeline: { ...data.parsed, issue: data.issueNum },
    budget: { remaining, today_spent: data.budgetCfg?.enabled ? String(data.todaySpent) : "0.00" },
    errors: data.errors,
    prev_score: prevScore,
    ts: formatIsoUtcSeconds(now),
  };
  const budgetTrajectory = computeBudgetTrajectory(
    data.budgetCfg,
    data.todaySpent,
    data.avgStageCost,
    data.parsed.stage,
  );
  return { report, budgetTrajectory };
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
  if (data.issueNum && data.progress !== null) {
    await store.writeLastHealthScore(data.issueNum, built.report.health_score);
  }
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
