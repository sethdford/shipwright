import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";

/** True when the run's branch already differs from its base, from an earlier build of this run. */
export async function branchHasChanges(state: PipelineState, ctx: StageContext): Promise<boolean> {
  return (await ctx.ports.git.diffStat(ctx.repoRoot, state.baseBranch)).trim() !== "";
}

/**
 * Ends a build, and fails it when neither it nor an earlier one changed anything: going on would end as
 * "complete" with an empty PR. A repair or a resumed build can rightly change nothing, because the
 * branch already carries the work; the gates judge that work again.
 */
export async function finishBuild(
  changed: boolean,
  usage: StageOutcome,
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  if (changed) return ok(usage);
  if (await branchHasChanges(state, ctx)) {
    ctx.emit("  Build changed nothing new; the branch keeps its earlier changes");
    return ok(usage);
  }
  return err({
    kind: "failed",
    message: `build changed nothing: the agent finished without a patch and the branch has no changes against ${state.baseBranch}`,
  });
}
