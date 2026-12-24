/**
 * The loop's two spending limits, checked before each iteration: the daily cap (ADR-0007) and,
 * when the pipeline gives one with `--max-cost`, what is left of the run's budget (ADR-0050).
 */

import type { LoopRunState } from "../domain/loop-convergence";
import type { DailyBudgetStatus } from "../loop-ports";
import type { LoopFrontierState } from "./loop-frontier";

export interface BudgetCheck {
  readonly stop: boolean;
  /** The tighter of the two limits, for the builder's budget hints; null when neither is known. */
  readonly status: DailyBudgetStatus | null;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

async function stopFor(
  ctx: LoopFrontierState,
  spentUsd: number,
  limitUsd: number | null,
  scope: "day" | "run",
): Promise<BudgetCheck> {
  const what = scope === "run" ? "Run budget spent" : "Budget exhausted";
  const limitPart = limitUsd !== null ? ` / ${usd(limitUsd)}` : "";
  ctx.emit(`${what} (${usd(spentUsd)}${limitPart}) — stopping (LOOP BUDGET_EXHAUSTED)`);
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "loop.budget_exhausted",
    at: new Date(ctx.ports.now()).toISOString(),
    data: { spentUsd, limitUsd, scope },
  });
  return { stop: true, status: null };
}

const leftOf = (s: DailyBudgetStatus): number =>
  s.limitUsd === null ? Number.POSITIVE_INFINITY : s.limitUsd - s.spentUsd;

/** Stops the loop when either limit is spent; otherwise says which one is closer. */
export async function checkBudgets(
  state: LoopRunState,
  ctx: LoopFrontierState,
): Promise<BudgetCheck> {
  const daily = await ctx.ports.budget.checkDailyBudget();
  const day = daily.ok ? daily.value : null;
  if (day?.exhausted) return stopFor(ctx, day.spentUsd, day.limitUsd, "day");
  const cap = ctx.opts.maxCostUsd;
  if (cap <= 0) return { stop: false, status: day };
  if (state.costUsd >= cap) return stopFor(ctx, state.costUsd, cap, "run");
  const run: DailyBudgetStatus = { exhausted: false, spentUsd: state.costUsd, limitUsd: cap };
  return { stop: false, status: day && leftOf(day) < leftOf(run) ? day : run };
}
