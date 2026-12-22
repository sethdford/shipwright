/** The pipeline's side of learning from failures: a gate fails, a build repairs it, the gate passes. */

import { withoutLoopMarkers } from "../domain/loop-convergence";
import type { OpenFailure, PipelineState, StageId } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import type { StageContext } from "./pipeline-stage-intake";

export interface LessonSource {
  readonly repoRoot: string;
  readonly ports: PipelinePorts;
}

const runOf = (state: PipelineState, src: LessonSource) => ({
  repoRoot: src.repoRoot,
  runId: state.runId,
});

/** Lessons for the failure being repaired, or for the task when nothing has failed. */
export async function recallLessons(state: PipelineState, ctx: StageContext): Promise<string> {
  const task = `${state.goal}\n${state.issueBody}`;
  const query = state.lastError ? { error: state.lastError } : { task };
  return (await ctx.ports.lessons?.recall(runOf(state, ctx), query)) ?? "";
}

/** After `stage` failed. `next` is running when a build will now try to repair it. */
export async function noteGateFailure(
  next: PipelineState,
  stage: StageId,
  error: string,
  src: LessonSource,
): Promise<PipelineState> {
  if (!next.agentFailure) await src.ports.lessons?.checkFailed(runOf(next, src), error);
  return next.status === "running" ? { ...next, openFailure: { stage, error } } : next;
}

const AGENT_LINE = /^ {2}Agent: ok — (.+)$/gm;

/** Adds what this build changed to the failure it was asked to repair. */
export async function describeRepair(
  state: PipelineState,
  ctx: StageContext,
  baseSha: string,
  loopOutput: string,
): Promise<Partial<PipelineState>> {
  if (!state.openFailure) return {};
  const fix = [...loopOutput.matchAll(AGENT_LINE)].at(-1)?.[1] ?? "";
  const files = (await ctx.ports.git.changedFiles?.(ctx.repoRoot, baseSha)) ?? [];
  return { openFailure: { ...state.openFailure, fix: withoutLoopMarkers(fix), files } };
}

/** `stage` passed. When it had failed and a build changed something since, that is a lesson. */
export async function noteGatePassed(
  open: OpenFailure | undefined,
  state: PipelineState,
  stage: StageId,
  src: LessonSource,
): Promise<OpenFailure | undefined> {
  if (open?.stage !== stage) return open;
  const { error, fix, files } = open;
  if (fix && files && files.length > 0) {
    await src.ports.lessons?.repaired(runOf(state, src), { stage, error, fix, files });
  }
  return undefined;
}

export async function noteRunFinished(final: PipelineState, src: LessonSource): Promise<void> {
  if (final.status !== "complete" && final.status !== "failed") return;
  await src.ports.lessons?.finished(runOf(final, src), {
    success: final.status === "complete",
    repairs: final.selfHealCount,
    costUsd: (final.earlierCostUsd ?? 0) + final.costUsd,
  });
}
