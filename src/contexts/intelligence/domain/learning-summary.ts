/** Pure F1 learning summary for `shipwright cost show`: the recent trend, finished runs, best template. */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { RunSummary } from "../../../shared/kernel/run-summary";

export type FinishedStatus = "success" | "failure";
export type TrendArrow = "↑" | "↓" | "→";

/** Finished runs of one pipeline template; `rate` is successes / runs. */
export interface TemplateStat {
  readonly template: string;
  readonly runs: number;
  readonly successes: number;
  readonly rate: number;
}

export interface LearningSummary {
  /** The last `TREND_WINDOW` finished runs, oldest first; `arrow` is null with fewer than two. */
  readonly trend: { readonly runs: readonly FinishedStatus[]; readonly arrow: TrendArrow | null };
  readonly finishedRuns: number;
  /** YYYY-MM-DD of the oldest finished run's start, or null when no run has finished. */
  readonly firstRunDate: string | null;
  /** Highest rate first; ties go to more runs, then template name, so the order is stable. */
  readonly templates: readonly TemplateStat[];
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

/** `runs` is oldest first, as `summarizeRuns` gives it. */
export function summarizeLearning(runs: readonly RunSummary[]): LearningSummary {
  const finished = runs.filter((r) => isFinished(r.status));
  const statuses = finished.map((r) => r.status as FinishedStatus);
  const recent = statuses.slice(-TREND_WINDOW);
  const first = finished[0];
  return {
    trend: { runs: recent, arrow: trendArrow(recent) },
    finishedRuns: finished.length,
    firstRunDate: first ? (/^\d{4}-\d{2}-\d{2}/.exec(first.startedAt)?.[0] ?? null) : null,
    templates: templateStats(finished),
  };
}

export function learningJson(l: LearningSummary): Record<string, unknown> {
  return {
    trend: { runs: l.trend.runs, arrow: l.trend.arrow },
    finished_runs: l.finishedRuns,
    first_run_date: l.firstRunDate,
    templates: l.templates.map((t) => ({ ...t })),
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
