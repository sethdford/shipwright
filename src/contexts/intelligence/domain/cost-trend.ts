/** Pure F1 half-over-half spending trend for `cost show`; the caller supplies the clock. */
import type { CostRecord } from "./cost";

export interface CostTrend {
  readonly direction: "increasing" | "decreasing" | "stable";
  /** Whole-percent change from the first half to the second; null when the first half spent nothing. */
  readonly pct: number | null;
}

const THRESHOLD_PCT = 10;

/** Splits the period ending at `nowEpochSec` at its midpoint and compares the two halves' spend. */
export function costTrend(
  entries: readonly CostRecord[],
  periodDays: number,
  nowEpochSec: number,
): CostTrend {
  const start = nowEpochSec - periodDays * 86_400;
  const mid = nowEpochSec - (periodDays * 86_400) / 2;
  let first = 0;
  let second = 0;
  for (const e of entries) {
    if (e.tsEpoch < start || e.tsEpoch > nowEpochSec) continue;
    if (e.tsEpoch < mid) first += e.costUsd;
    else second += e.costUsd;
  }
  if (first <= 0) return { direction: second > 0 ? "increasing" : "stable", pct: null };
  const pct = Math.round(((second - first) / first) * 100) || 0;
  if (pct > THRESHOLD_PCT) return { direction: "increasing", pct };
  if (pct < -THRESHOLD_PCT) return { direction: "decreasing", pct };
  return { direction: "stable", pct };
}

/** The SPENDING trend line for the text dashboard. */
export function renderCostTrendLine(t: CostTrend): string {
  const label = "    Trend:          ";
  if (t.pct === null) {
    const arrow = t.direction === "increasing" ? "↑ increasing" : "→ stable";
    return `${label}${arrow} (no spending in the first half)`;
  }
  if (t.direction === "increasing") return `${label}↑ ${t.pct}% (increasing)`;
  if (t.direction === "decreasing") return `${label}↓ ${Math.abs(t.pct)}% (decreasing)`;
  return `${label}→ stable`;
}
