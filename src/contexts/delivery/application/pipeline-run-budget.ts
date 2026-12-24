/**
 * The run's planned budget (ADR-0050). A run that has spent it waits for a person before its next
 * agent stage. Each approval adds the planned amount once more. `--skip-gates` does not answer.
 */
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { AGENT_STAGES } from "./pipeline-budget-gate";
import { recordResumeFacts } from "./pipeline-resume";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** What the run was planned to spend, has spent, and may spend. */
export function budgetOf(state: PipelineState, ctx: StageContext) {
  const planned = resolveTeamPlan(state, ctx).budgetUsd;
  const spent = (state.earlierCostUsd ?? 0) + state.costUsd;
  return { planned, spent, limit: state.approvedBudgetUsd ?? planned };
}

/**
 * What a build loop started now may spend: the rest of the run's budget, split evenly between
 * `loops` that start together, at least $0.50 each so a started stage can still finish one round.
 * The loop checks it before each iteration (#9277).
 */
export function loopCostCap(
  state: PipelineState,
  ctx: StageContext,
  loops = 1,
): { maxCostUsd?: number } {
  const { spent, limit } = budgetOf(state, ctx);
  if (Number.isNaN(limit) || limit <= 0) return {};
  const share = (limit - spent) / Math.max(1, Math.floor(loops));
  return { maxCostUsd: Math.max(0.5, Math.floor(share * 100) / 100) };
}

const isSpent = (state: PipelineState, stage: StageId, ctx: StageContext): boolean => {
  const { spent, limit } = budgetOf(state, ctx);
  return AGENT_STAGES.has(stage) && spent >= limit;
};

/** The state to run `stage` with, or null when the run has to wait for a person first. */
export async function withinRunBudget(
  state: PipelineState,
  stage: StageId,
  ctx: StageContext,
): Promise<PipelineState | null> {
  if (!isSpent(state, stage, ctx)) return state;
  if (state.approvedStage !== stage) {
    const sent = await ctx.ports.durability.signals.take(state.runId, `approve:${stage}`);
    if (!sent.ok || !sent.value) return null;
  }
  const { planned, spent } = budgetOf(state, ctx);
  const approvedBudgetUsd = spent + planned;
  ctx.emit(
    `  \u2713 ${usd(planned)} more approved: the run may now spend ${usd(approvedBudgetUsd)}`,
  );
  // One approval counts once: a later round of the same stage has to ask again.
  const granted = { ...state, approvedBudgetUsd, approvedStage: undefined };
  await recordResumeFacts(granted, ctx.fence, ctx.ports);
  return granted;
}

/** A CI machine is gone when a person answers: there a new run goes on with the kept one. */
const howToGoOn = (stage: StageId, issue: number, ciRunId?: string): string =>
  ciRunId
    ? `\`gh workflow run shipwright-pipeline.yml -f issue_number=${issue} -f approve_run=${ciRunId}\` within 30 days.`
    : `\`shipwright pipeline approve ${stage}\` where the run was started. Without a daemon, also run \`shipwright pipeline resume\`.`;

/** Says why the run waits at `stage`, on the issue too, when its budget is spent. */
export async function explainSpentBudget(
  state: PipelineState,
  stage: StageId,
  ctx: StageContext,
): Promise<void> {
  if (!isSpent(state, stage, ctx)) return;
  const { planned, spent, limit } = budgetOf(state, ctx);
  const why = `This run has spent ${usd(spent)} of the ${usd(limit)} it may spend, so it waits before the \`${stage}\` stage.`;
  ctx.emit(`  ${why}`);
  const issue = Number(state.issueNumber);
  if (ctx.opts.noGithub || !Number.isInteger(issue) || issue <= 0) return;
  const body = [
    `**Waiting for a person.** ${why}`,
    "",
    `To let it spend another ${usd(planned)}, run ${howToGoOn(stage, issue, ctx.ports.ciRunId)}`,
  ].join("\n");
  const key = idempotencyKey("pipeline", state.runId, "budget-wait", stage, limit.toFixed(2));
  const said = await ctx.ports.githubWriter.commentOnIssue(ctx.fence, key, issue, body);
  if (!said.ok) ctx.emit(`  Could not comment on the issue: ${said.error.message}`);
}
