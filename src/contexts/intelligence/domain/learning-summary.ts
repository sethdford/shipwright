/** Pure F1 learning summary for `shipwright cost show`: trend, runs, templates, models, improvement. */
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

/** One time window; `successRate` and `costPerRunUsd` are null when `runs` is 0. */
export interface WindowStat {
  readonly runs: number;
  readonly successRate: number | null;
  readonly costPerRunUsd: number | null;
}

/** Recent minus prior, for two windows that both have runs. */
export interface WindowChange {
  readonly runs: number;
  readonly successRate: number;
  readonly costPerRunUsd: number;
}

/** `change` is null when either window has no runs. */
export interface Improvement {
  readonly recent: WindowStat;
  readonly prior: WindowStat;
  readonly change: WindowChange | null;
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
  readonly improvement: Improvement;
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

const DAY_MS = 86_400_000;

/** Finished runs started, and cost entries stamped, in the half-open window [fromMs, toMs). */
function windowStat(
  finished: readonly RunSummary[],
  entries: readonly CostRecord[],
  fromMs: number,
  toMs: number,
): WindowStat {
  const inside = (ms: number) => ms >= fromMs && ms < toMs;
  const runs = finished.filter((r) => inside(Date.parse(r.startedAt)));
  if (runs.length === 0) return { runs: 0, successRate: null, costPerRunUsd: null };
  const cost = entries.filter((e) => inside(e.tsEpoch * 1000)).reduce((s, e) => s + e.costUsd, 0);
  const wins = runs.filter((r) => r.status === "success").length;
  return {
    runs: runs.length,
    successRate: round4(wins / runs.length),
    costPerRunUsd: round4(cost / runs.length),
  };
}

/** Recent is [now − 7d, now), prior is [now − 37d, now − 7d); a run exactly at `nowMs` is in neither. */
export function improvement(
  finished: readonly RunSummary[],
  entries: readonly CostRecord[],
  nowMs: number,
): Improvement {
  const recent = windowStat(finished, entries, nowMs - 7 * DAY_MS, nowMs);
  const prior = windowStat(finished, entries, nowMs - 37 * DAY_MS, nowMs - 7 * DAY_MS);
  const { successRate: rRate, costPerRunUsd: rCost } = recent;
  const { successRate: pRate, costPerRunUsd: pCost } = prior;
  if (rRate === null || rCost === null || pRate === null || pCost === null) {
    return { recent, prior, change: null };
  }
  const change = {
    runs: recent.runs - prior.runs,
    successRate: round4(rRate - pRate),
    costPerRunUsd: round4(rCost - pCost),
  };
  return { recent, prior, change };
}

/**
 * `runs` is oldest first, as `summarizeRuns` gives it; `entries` is the whole cost ledger; `nowMs` is
 * the injected clock for the improvement windows (callers pass `store.now()`).
 */
export function summarizeLearning(
  runs: readonly RunSummary[],
  entries: readonly CostRecord[] = [],
  nowMs = 0,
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
    improvement: improvement(finished, entries, nowMs),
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
    improvement: {
      recent: windowJson(l.improvement.recent),
      prior: windowJson(l.improvement.prior),
      change: l.improvement.change ? windowJson(l.improvement.change) : null,
    },
  };
}

const windowJson = (w: WindowStat) => ({
  runs: w.runs,
  success_rate: w.successRate,
  cost_per_run_usd: w.costPerRunUsd,
});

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
    ...improvementLines(l.improvement),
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

const plural = (n: number): string => (Math.abs(n) === 1 ? "run" : "runs");

function windowLine(label: string, w: WindowStat): string {
  if (w.successRate === null || w.costPerRunUsd === null) return `      ${label}  no runs`;
  return `      ${label}  ${String(Math.round(w.successRate * 100)).padStart(3)}%  (${w.runs} ${plural(w.runs)})  $${w.costPerRunUsd.toFixed(2)}/run`;
}

function improvementLines(i: Improvement): string[] {
  const lines = [
    "    Improvement:    last 7 days vs the 30 days before",
    windowLine("Last 7 days:  ", i.recent),
    windowLine("Prior 30 days:", i.prior),
  ];
  const c = i.change;
  if (!c) return lines;
  const sign = (n: number) => (n < 0 ? "-" : "+");
  const pts = Math.round(c.successRate * 100);
  const usd = `${sign(c.costPerRunUsd)}$${Math.abs(c.costPerRunUsd).toFixed(2)}`;
  return [
    ...lines,
    `      Change:         ${sign(pts)}${Math.abs(pts)} pts  ${sign(c.runs)}${Math.abs(c.runs)} ${plural(c.runs)}  ${usd}/run`,
  ];
}
