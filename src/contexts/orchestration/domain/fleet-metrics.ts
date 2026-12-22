import { byCodeUnit } from "../../../shared/kernel/order";
import type { RunEvent } from "../../../shared/kernel/run-history";

/** Pure fleet DORA metrics computation for `shipwright fleet metrics`. */

export interface FleetMetricsRepo {
  readonly completed: number;
  readonly successes: number;
  readonly failures: number;
  readonly deploy_freq_per_week: number;
  readonly change_failure_rate_pct: number;
}

export interface FleetMetricsReport {
  readonly period: string;
  readonly periodDays: number;
  readonly repos: Readonly<Record<string, FleetMetricsRepo>>;
  readonly aggregate: {
    readonly completed: number;
    readonly successes: number;
    readonly failures: number;
  };
}

export function computeFleetMetrics(
  events: readonly RunEvent[],
  periodDays: number,
  nowEpoch: number,
): FleetMetricsReport | null {
  const inPeriod = events.filter((ev) => ev.ts_epoch >= nowEpoch - periodDays * 86_400);
  if (inPeriod.length === 0) return null;

  const grouped = new Map<string, { completed: number; successes: number; failures: number }>();
  for (const ev of inPeriod.filter((event) => event.type === "pipeline.completed")) {
    const key = (typeof ev.repo === "string" && ev.repo.trim()) || "default";
    const cur = grouped.get(key) ?? { completed: 0, successes: 0, failures: 0 };
    cur.completed++;
    if (ev.result === "success") cur.successes++;
    if (ev.result === "failure") cur.failures++;
    grouped.set(key, cur);
  }

  const repos: Record<string, FleetMetricsRepo> = {};
  let totalCompleted = 0;
  let totalSuccesses = 0;
  let totalFailures = 0;
  for (const key of [...grouped.keys()].sort(byCodeUnit)) {
    const c = grouped.get(key) ?? { completed: 0, successes: 0, failures: 0 };
    totalCompleted += c.completed;
    totalSuccesses += c.successes;
    totalFailures += c.failures;
    const freq = periodDays > 0 ? Number((c.successes / (periodDays / 7)).toFixed(1)) : 0;
    const cfr = c.completed > 0 ? Number(((c.failures / c.completed) * 100).toFixed(1)) : 0;
    repos[key] = { ...c, deploy_freq_per_week: freq, change_failure_rate_pct: cfr };
  }
  return {
    period: `${periodDays}d`,
    periodDays,
    repos,
    aggregate: { completed: totalCompleted, successes: totalSuccesses, failures: totalFailures },
  };
}
