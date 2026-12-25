/** Pure F1 learning summary for `shipwright cost show`: trend, finished runs, templates, models by stage. */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { RunSummary } from "../../../shared/kernel/run-summary";
import type { CostRecord } from "./cost";

export type FinishedStatus = "success" | "failure";
export type TrendArrow = "↑" | "↓" | "→";

/** Finished runs of one pipeline template; `rate` is successes / runs. */
export interface TemplateStat {
  readonly template: string;
  readonly runs: number;
  readonly successes: number;
  readonly rate: number;
}

/** Cost entries of one (stage, model) pair; `costUsd` is rounded to 4 decimals. */
export interface ModelStageStat {
  readonly stage: string;
  readonly model: string;
  readonly calls: number;
  readonly costUsd: number;
}

export interface LearningSummary {
  /** The last `TREND_WINDOW` finished runs, oldest first; `arrow` is null with fewer than two. */
  readonly trend: { readonly runs: readonly FinishedStatus[]; readonly arrow: TrendArrow | null };
  readonly finishedRuns: number;
  /** YYYY-MM-DD of the oldest finished run's start, or null when no run has finished. */
  readonly firstRunDate: string | null;
  /** Highest rate first; ties go to more runs, then template name, so the order is stable. */
  readonly templates: readonly TemplateStat[];
  /** By stage name, then highest cost first, then model name. */
  readonly modelsByStage: readonly ModelStageStat[];
}

export const TREND_WINDOW = 10;

const isFinished = (status: string): status is FinishedStatus =>
  status === "success" || status === "failure";

const successes = (runs: readonly FinishedStatus[]): number =>
  runs.filter((s) => s === "success").length;

/**
 * Split rule: the newer half is the last floor(n/2) runs and the older half is the rest, so ten runs
 * compare the newer five with the older five. ↑ when the newer half has the higher success rate,
 * ↓ when lower, → when equal; null with fewer than two runs.
 */
export function trendArrow(runs: readonly FinishedStatus[]): TrendArrow | null {
  const newerCount = Math.floor(runs.length / 2);
  if (newerCount === 0) return null;
  const older = runs.slice(0, runs.length - newerCount);
  const newer = runs.slice(runs.length - newerCount);
  // Compare newer/newerCount with older/olderCount without floating point.
  const diff = successes(newer) * older.length - successes(older) * newer.length;
  if (diff > 0) return "↑";
  if (diff < 0) return "↓";
  return "→";
}

/** Groups finished runs by `pipeline`; a run with no template counts as "unknown". */
export function templateStats(finished: readonly RunSummary[]): TemplateStat[] {
  const tally = new Map<string, { runs: number; successes: number }>();
  for (const r of finished) {
    const key = r.pipeline ?? "unknown";
    const t = tally.get(key) ?? { runs: 0, successes: 0 };
    t.runs += 1;
    if (r.status === "success") t.successes += 1;
    tally.set(key, t);
  }
  return [...tally]
    .map(([template, t]) => ({ template, ...t, rate: t.successes / t.runs }))
    .sort((a, b) => b.rate - a.rate || b.runs - a.runs || byCodeUnit(a.template, b.template));
}

/** Groups cost entries by (stage, model); an empty stage or model counts as "unknown". */
export function modelsByStage(entries: readonly CostRecord[]): ModelStageStat[] {
  const tally = new Map<string, { stage: string; model: string; calls: number; cost: number }>();
  for (const e of entries) {
    const stage = e.stage || "unknown";
    const model = e.model || "unknown";
    const key = JSON.stringify([stage, model]);
    const t = tally.get(key) ?? { stage, model, calls: 0, cost: 0 };
    t.calls += 1;
    t.cost += e.costUsd;
    tally.set(key, t);
  }
  return [...tally.values()]
    .map((t) => ({ stage: t.stage, model: t.model, calls: t.calls, costUsd: round4(t.cost) }))
    .sort(
      (a, b) =>
        byCodeUnit(a.stage, b.stage) || b.costUsd - a.costUsd || byCodeUnit(a.model, b.model),
    );
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/** `runs` is oldest first, as `summarizeRuns` gives it; `entries` is the whole cost ledger. */
export function summarizeLearning(
  runs: readonly RunSummary[],
  entries: readonly CostRecord[] = [],
): LearningSummary {
  const finished = runs.filter((r) => isFinished(r.status));
  const statuses = finished.map((r) => r.status as FinishedStatus);
  const recent = statuses.slice(-TREND_WINDOW);
  const first = finished[0];
  return {
    trend: { runs: recent, arrow: trendArrow(recent) },
    finishedRuns: finished.length,
    firstRunDate: first ? (/^\d{4}-\d{2}-\d{2}/.exec(first.startedAt)?.[0] ?? null) : null,
    templates: templateStats(finished),
    modelsByStage: modelsByStage(entries),
  };
}

export function learningJson(l: LearningSummary): Record<string, unknown> {
  return {
    trend: { runs: l.trend.runs, arrow: l.trend.arrow },
    finished_runs: l.finishedRuns,
    first_run_date: l.firstRunDate,
    templates: l.templates.map((t) => ({ ...t })),
    models_by_stage: l.modelsByStage.map((m) => ({
      stage: m.stage,
      model: m.model,
      calls: m.calls,
      cost_usd: m.costUsd,
    })),
  };
}

export function renderLearningLines(l: LearningSummary): string[] {
  const marks = l.trend.runs.map((s) => (s === "success" ? "✓" : "✗")).join("");
  const trend =
    l.trend.runs.length === 0
      ? "no finished runs yet"
      : `${marks}  ${l.trend.arrow ?? "(needs 2+ runs)"}`;
  const since = l.firstRunDate ? ` since ${l.firstRunDate}` : "";
  const count = l.finishedRuns === 0 ? "no finished runs yet" : `${l.finishedRuns}${since}`;
  return [
    "",
    "  LEARNING",
    `    Last ${TREND_WINDOW} runs:   ${trend}`,
    `    Finished runs:  ${count}`,
    ...templateLines(l.templates),
    ...modelLines(l.modelsByStage),
  ];
}

function templateLines(templates: readonly TemplateStat[]): string[] {
  if (templates.length === 0) return ["    Templates:      no data yet"];
  const width = Math.max(...templates.map((t) => t.template.length));
  return [
    "    Templates:      success rate (runs)",
    ...templates.map(
      (t) =>
        `      ${t.template.padEnd(width)}  ${String(Math.round(t.rate * 100)).padStart(3)}%  (${t.runs} ${t.runs === 1 ? "run" : "runs"})`,
    ),
  ];
}

function modelLines(rows: readonly ModelStageStat[]): string[] {
  if (rows.length === 0) return ["    Models by stage: no data"];
  const stageWidth = Math.max(...rows.map((r) => r.stage.length));
  const modelWidth = Math.max(...rows.map((r) => r.model.length));
  return [
    "    Models by stage: calls and cost",
    ...rows.map(
      (r, i) =>
        `      ${(rows[i - 1]?.stage === r.stage ? "" : r.stage).padEnd(stageWidth)}  ${r.model.padEnd(modelWidth)}  ${String(r.calls).padStart(3)} ${r.calls === 1 ? "call " : "calls"}  $${r.costUsd.toFixed(2)}`,
    ),
  ];
}
