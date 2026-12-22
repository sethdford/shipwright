/**
 * Daily budget gate for the pipeline's agent stages. The build loop already stops on a spent
 * budget, but plan and design ran (and spent) first, so every retry of a blocked run paid for two
 * agent stages before failing in build. Each agent stage now checks before it starts.
 */
import type { StageId } from "../domain/pipeline-types";
import type { StageContext } from "./pipeline-stage-intake";

export const AGENT_STAGES: ReadonlySet<StageId> = new Set([
  "plan",
  "design",
  "build",
  "review",
  "steward",
]);

/** True when the daily budget is used up. */
export async function spentToday(ctx: StageContext): Promise<boolean> {
  const b = await ctx.ports.budget?.checkDailyBudget();
  return b?.ok === true && b.value.exhausted;
}

/** Why `stage` may not start (budget spent), or null when it may. */
export async function budgetBlock(stage: StageId, ctx: StageContext): Promise<string | null> {
  if (!AGENT_STAGES.has(stage) || !ctx.ports.budget) return null;
  const b = await ctx.ports.budget.checkDailyBudget();
  if (!b.ok || !b.value.exhausted) return null;
  const limit = b.value.limitUsd === null ? "" : ` of $${b.value.limitUsd.toFixed(2)}`;
  return `Daily budget exhausted ($${b.value.spentUsd.toFixed(2)}${limit} spent); not starting ${stage}`;
}
