/** Pure F1 learning summary for `shipwright cost show`: the recent trend and how many runs finished. */
import type { RunSummary } from "../../../shared/kernel/run-summary";

export type FinishedStatus = "success" | "failure";
export type TrendArrow = "↑" | "↓" | "→";

export interface LearningSummary {
  /** The last `TREND_WINDOW` finished runs, oldest first; `arrow` is null with fewer than two. */
  readonly trend: { readonly runs: readonly FinishedStatus[]; readonly arrow: TrendArrow | null };
  readonly finishedRuns: number;
  /** YYYY-MM-DD of the oldest finished run's start, or null when no run has finished. */
  readonly firstRunDate: string | null;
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
  };
}

export function learningJson(l: LearningSummary): Record<string, unknown> {
  return {
    trend: { runs: l.trend.runs, arrow: l.trend.arrow },
    finished_runs: l.finishedRuns,
    first_run_date: l.firstRunDate,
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
  ];
}
