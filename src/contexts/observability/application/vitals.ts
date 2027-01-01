import { pastRuns, runsOfRepo } from "../../../shared/kernel/past-runs";
import { type Outlook, outlookFor, type VitalsVerdict, verdictOnOutlook } from "../domain/outlook";
import { type RunProgress, runProgress } from "../domain/run-progress";
import { formatIsoUtcSeconds } from "../domain/status";
import {
  type BudgetTrajectory,
  computeBudgetTrajectory,
  parseVitalsPipelineState,
  recommendedActionFor,
  type VitalsReport,
} from "../domain/vitals";
import type { VitalsRequest } from "../domain/vitals-args";
import { renderVitalsDashboard } from "../domain/vitals-render";
import type { VitalsStore } from "../ports";

function utcTodayStartEpochSec(now: Date): number {
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
}

const percent = (chance: number): number => Math.round(chance * 100);

/** A run that waits for a person did its part, and one that ended has no odds any more. */
function judge(
  run: RunProgress | null,
  events: Awaited<ReturnType<VitalsStore["readRunEvents"]>>,
): { readonly outlook: Outlook | null; readonly verdict: VitalsVerdict } {
  if (!run) return { outlook: null, verdict: "unknown" };
  if (run.status !== "running") return { outlook: null, verdict: "ended" };
  const outlook = outlookFor(run, runsOfRepo(pastRuns(events), run.repo));
  return { outlook, verdict: verdictOnOutlook(outlook, run) };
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
  const judged = judge(run, events);
  const told = run?.errors ?? { total: 0, unique: 0 };
  const errors = { total: told.total + logged.total, unique: told.unique + logged.unique };
  return {
    hasRun: run !== null || (stateMd !== null && !request.issueNum) || logged.total > 0,
    pipeline: { stage, iteration, elapsed, issue: request.issueNum || issue, status },
    ...judged,
    inStageS: judged.outlook && run ? run.secondsInStage : 0,
    errors,
    budgetCfg,
    todaySpent,
    avgStageCost,
  };
}

type VitalsInputs = Awaited<ReturnType<typeof loadVitalsInputs>>;

const evidenceOf = (o: Outlook): NonNullable<VitalsReport["evidence"]> => ({
  runs: o.recent,
  runs_in_this_place: o.alike,
  usual_score: percent(o.usualChance),
  low: percent(o.low),
  high: percent(o.high),
});

function assembleVitalsReport(
  data: VitalsInputs,
  now: Date,
): { readonly report: VitalsReport; readonly budgetTrajectory: BudgetTrajectory } {
  const { budgetCfg, todaySpent, pipeline, errors, outlook, verdict } = data;
  const remaining =
    budgetCfg?.enabled && budgetCfg.dailyBudgetUsd > 0
      ? (budgetCfg.dailyBudgetUsd - todaySpent).toFixed(2)
      : "unlimited";
  const report: VitalsReport = {
    health_score: outlook ? percent(outlook.chance) : null,
    verdict,
    recommended_action: recommendedActionFor(verdict),
    evidence: outlook ? evidenceOf(outlook) : null,
    pace: {
      in_stage_s: data.inStageS,
      usual_s: outlook?.stageUsualS ?? null,
      slow_s: outlook?.stageSlowS ?? null,
      to_finish_s: outlook?.toFinishS ?? null,
      fresh_start_s: outlook?.freshStartS ?? null,
    },
    pipeline,
    budget: { remaining, today_spent: budgetCfg?.enabled ? String(todaySpent) : "0.00" },
    errors,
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
): Promise<{
  readonly report: VitalsReport;
  readonly budgetTrajectory: BudgetTrajectory;
  readonly hasRun: boolean;
}> {
  const now = store.now();
  const data = await loadVitalsInputs(store, request, now);
  const built = assembleVitalsReport(data, now);
  return { ...built, hasRun: data.hasRun };
}

/** The report as text, or null when there is no pipeline run to score. */
export async function runVitals(
  store: VitalsStore,
  request: VitalsRequest,
): Promise<string | null> {
  const { report, budgetTrajectory, hasRun } = await computeVitalsReport(store, request);
  if (!hasRun && request.mode !== "budget") return null;
  switch (request.mode) {
    case "json":
      return JSON.stringify(report, null, 2);
    case "score":
      return String(report.health_score ?? report.verdict);
    case "verdict":
      return report.verdict;
    case "budget":
      return budgetTrajectory;
    case "dashboard":
      return renderVitalsDashboard(report, budgetTrajectory);
  }
}
