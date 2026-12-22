// Pre-dispatch budget guard (spec §6.2). Same arithmetic as scripts/sw-cost.sh: today is the UTC
// calendar day, and a cap of 0 or a disabled budget means unlimited.

import { budgetAllows } from "../../../shared/kernel/verified-core";

export interface CostEntry {
  readonly costUsd: number;
  readonly atEpochS: number;
  /** The PR the pipeline run produced, when the run opened one (bash `cost_record`, arg 7). */
  readonly pr?: number;
  /** The issue the run worked on. */
  readonly issue?: string;
}

export interface DailyBudget {
  readonly limitUsd: number;
}

export interface BudgetVerdict {
  readonly allowed: boolean;
  /** `null` when no daily cap is configured. */
  readonly limitUsd: number | null;
  readonly spentTodayUsd: number;
  readonly remainingUsd: number | null;
  /**
   * Set (to true) when neither `budget.json` nor `costs.json` exists, as on a CI runner: the gate
   * passes but nothing was checked, and every report says so. Absent otherwise.
   */
  readonly noData?: true;
  /** Set when the ledger is full and starts today, so today's spend may be undercounted. */
  readonly truncated?: true;
}

/** `sw-cost.sh` keeps only the newest 1000 entries in costs.json. */
export const LEDGER_CAPACITY = 1000;

export function utcDayStartEpochS(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
}

/** Whole millionths of a dollar, so that sums and comparisons are exact. NaN blocks the dispatch. */
function toMicros(amountUsd: number): number {
  const micros = Math.round(amountUsd * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : Number.NaN;
}

/**
 * The rule shared with `sw-cost.sh check-budget` and the daemon: something must be left
 * (spend below the cap, the daemon's `remaining <= 0` block) and the estimate must fit
 * (spend plus estimate at most the cap). An estimate that lands exactly on the cap is allowed.
 */
export function evaluateBudget(
  budget: DailyBudget | null,
  entries: readonly CostEntry[],
  nowMs: number,
  estimateUsd = 0,
): BudgetVerdict {
  const since = utcDayStartEpochS(nowMs);
  const spentTodayUsd = entries
    .filter((e) => e.atEpochS >= since)
    .reduce((sum, e) => sum + e.costUsd, 0);
  if (budget === null) {
    return { allowed: true, limitUsd: null, spentTodayUsd, remainingUsd: null };
  }
  // A full ledger whose oldest kept entry is already today has dropped older entries of today,
  // so the total is only a lower bound: block rather than guess.
  const oldest = entries.reduce((m, e) => Math.min(m, e.atEpochS), Number.POSITIVE_INFINITY);
  const truncated = entries.length >= LEDGER_CAPACITY && oldest >= since;
  const [spent, estimate, cap] = [spentTodayUsd, estimateUsd, budget.limitUsd].map(toMicros);
  return {
    allowed: budgetAllows(!truncated, spent as number, estimate as number, cap as number),
    limitUsd: budget.limitUsd,
    spentTodayUsd,
    remainingUsd: budget.limitUsd - spentTodayUsd,
    ...(truncated ? { truncated: true as const } : {}),
  };
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export function describeBudget(v: BudgetVerdict): string {
  if (v.noData) {
    return "no cost data (no budget.json or costs.json found); budget not enforced";
  }
  if (v.truncated) return "cost ledger truncated today; spend unknown";
  if (v.limitUsd === null || v.remainingUsd === null) {
    const spent = usd(v.spentTodayUsd);
    return `no daily cap (${spent} spent today); set one with: shipwright cost budget set <usd>`;
  }
  const left = usd(Math.max(0, v.remainingUsd));
  return `${usd(v.spentTodayUsd)} of ${usd(v.limitUsd)} spent today (UTC); ${left} left`;
}
