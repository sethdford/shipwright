/** The `build` stage of an issue that was cut into subtasks: they are built first, in waves (ADR-0073). */
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import type { StageFailure } from "../domain/stage-usage";
import type { PipelineBuildLoopRequest } from "../pipeline-ports";
import type { BuildContext } from "./pipeline-build-request";
import { branchHasChanges } from "./pipeline-empty-build";
import { loopCostCap } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";
import { isThin } from "./pipeline-thin-build";
import { buildParts, MAX_WORKERS } from "./subtask-build";

/**
 * The locked tests are not named to the loop, because one subtask cannot pass them. Neither is the
 * run: messages of a person and lessons are for the build that sees the whole change.
 */
function subtaskRequest(
  state: PipelineState,
  ctx: StageContext,
  build: BuildContext,
  parts: number,
  dir: string,
  goal: string,
): PipelineBuildLoopRequest {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const effort = ctx.opts.effort || role?.effort;
  return {
    repoDir: dir,
    goal,
    testCmd: build.testCmd,
    ...(build.fastCmd ? { fastTestCmd: build.fastCmd } : {}),
    maxIterations: ctx.opts.maxIterations ?? stageCount(state, "build", "max_iterations", 20),
    model: stageModel(state, "build", ctx.opts.model, role?.model),
    ...(ctx.opts.fallbackModel ? { fallbackModel: ctx.opts.fallbackModel } : {}),
    ...(effort ? { effort } : {}),
    local: ctx.opts.noGithub,
    // One share of the budget stays for the build that follows.
    ...loopCostCap(state, ctx, parts + 1),
    issueNumber: state.issueNumber,
  };
}

export interface PreparedBuild {
  /** The same build, on top of the subtasks that landed. */
  readonly build: BuildContext;
  readonly costUsd: number;
}

/**
 * Builds the subtasks that someone cut the issue into. Whatever they leave open or broken, the build
 * that follows sees the whole goal and has to pass every test, so a subtask never fails the stage.
 * Only a refused account does. Changes nothing when there are fewer than two subtasks.
 */
export async function buildSubtasksFirst(
  state: PipelineState,
  ctx: StageContext,
  build: BuildContext,
): Promise<Result<PreparedBuild, StageFailure>> {
  const issue = state.issueNumber || state.runId;
  const parallel = ctx.opts.parallel ?? false;
  const load = isThin(state) ? undefined : ctx.ports.intelligence?.loadDecomposedDag;
  const tasks = (await load?.(ctx.repoRoot, issue, parallel)) ?? [];
  if (tasks.length < 2) {
    if (parallel) ctx.emit(`  ⚠ No subtasks are kept for this issue, so it is built in one piece`);
    return ok({ build, costUsd: 0 });
  }
  // A repair or a resumed run goes on with the change that is there.
  if (await branchHasChanges(state, ctx, build.lockedTests)) return ok({ build, costUsd: 0 });
  const { repoRoot, ports, emit } = ctx;
  const built = await buildParts(
    {
      id: issue,
      ...build,
      repoRoot,
      workers: MAX_WORKERS,
      handoff: ports.handoff,
      loopRunner: ports.loopRunner,
      request: (dir, goal) => subtaskRequest(state, ctx, build, tasks.length, dir, goal),
      diff: async (dir, base) =>
        (await ports.git.diffText?.(dir, base, Number.POSITIVE_INFINITY)) ?? "",
      now: () => ports.now(),
      emit,
    },
    tasks,
  );
  if (!built) return ok({ build, costUsd: 0 });
  const { report, goal } = built;
  const path = `${repoRoot}/.claude/pipeline-artifacts/subtask-report.json`;
  await ports.artifacts.write(path, JSON.stringify(report, null, 2));
  const costUsd = report.totalCostUsd;
  if (report.refused) return err({ ...report.refused, usage: { costUsd } });
  return ok({ build: { ...build, baseSha: report.head, goal }, costUsd });
}
