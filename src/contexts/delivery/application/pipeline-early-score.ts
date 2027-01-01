/**
 * Measures what the merge rule will ask while the steward waits for the checks of the pull request
 * (ADR-0092). The run of issue 9508 waited 3 minutes for them, and then ran mutation tests for 5 more.
 */
import type { PipelineState } from "../domain/pipeline-types";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";

/** The answer itself is thrown away: what counts is the mutation score that this process now knows. */
async function askEarly(state: PipelineState, over: () => boolean, ctx: StageContext) {
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!head.ok) return;
  // A fix round makes a new commit, and the score of the old one is of no use then.
  const stopMeasuring = async () => {
    const now = await ctx.ports.git.headSha(ctx.repoRoot);
    return over() || !now.ok || now.value !== head.value;
  };
  await judgeMerge(state, head.value, { ...ctx, stopMeasuring });
}

/** Runs the steward stage. A failure to measure early is no failure: the merge stage measures then. */
export async function withEarlyScore(
  state: PipelineState,
  ctx: StageContext,
  steward: () => Promise<StageResult>,
): Promise<StageResult> {
  const merges = state.stages.some((s) => s.id === "merge" && s.enabled);
  if (ctx.opts.noGithub || !merges) return steward();
  let over = false;
  const early = askEarly(state, () => over, ctx).catch(() => undefined);
  try {
    const done = await steward();
    over = !done.ok;
    return done;
  } catch (cause) {
    over = true;
    throw cause;
  } finally {
    await early;
  }
}
