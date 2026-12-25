/** Pure F1 daily budget bar for `cost show`; the caller supplies today's spend. */
import { parseBudgetNumber, type RawBudgetState } from "./cost";

export interface CostBudgetBar {
  /** Null when no budget is set, disabled or 0. */
  readonly limitUsd: number | null;
  readonly spentUsd: number;
  /** Real whole percent of the limit spent, never capped; null without a budget. */
  readonly pct: number | null;
}

const BAR_WIDTH = 20;

/** Same "budget is set" rule as `cost budget show`, plus 0 counts as none (like remaining-budget). */
export function costBudgetBar(budget: RawBudgetState, spentUsd: number): CostBudgetBar {
  const limit = parseBudgetNumber(budget.rawDailyBudget);
  if (!budget.enabled || limit === null || limit === 0)
    return { limitUsd: null, spentUsd, pct: null };
  return { limitUsd: limit, spentUsd, pct: Math.round((spentUsd / limit) * 100) };
}

/** The Budget line for the text dashboard; full bar at 100% or more. */
export function renderCostBudgetBarLine(b: CostBudgetBar): string {
  const label = "    Budget:         ";
  if (b.limitUsd === null || b.pct === null) return `${label}no daily budget set`;
  const filled = Math.min(BAR_WIDTH, Math.round(b.pct / 5));
  const bar = "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
  return `${label}[${bar}] ${b.pct}% ($${b.spentUsd.toFixed(2)} / $${b.limitUsd.toFixed(2)})`;
}
