import { err } from "../../../shared/kernel/result";
import type { WorkerPatch } from "../domain/patch-integrator";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import { alsoSpent } from "../domain/stage-usage";
import { type DagTaskNode, scheduleTaskDag } from "../domain/task-dag";
import type { DecomposedTaskSpec, PipelineBuildLoopRequest } from "../pipeline-ports";
import {
  type DagExecutionPorts,
  executeTaskDag,
  type WorkerExecutionOutcome,
} from "./dag-executor";
import type { BuildContext } from "./pipeline-build-request";
import { finishBuild } from "./pipeline-empty-build";
import { loopCostCap } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext, type StageResult } from "./pipeline-stage-intake";

function toDagNodes(tasks: readonly DecomposedTaskSpec[], model: string): readonly DagTaskNode[] {
  return tasks.map((t) => ({
    id: t.id,
    title: t.title,
    role: "builder",
    goal: t.description || t.title,
    dependsOn: t.dependsOn,
    ownedPaths: t.ownedPaths ?? [],
    model,
    maxBudgetUsd: 2,
  }));
}

function buildNodeGoal(
  baseGoal: string,
  node: DagTaskNode,
  completedSummaries: ReadonlyMap<string, string>,
): string {
  const deps = node.dependsOn
    .map((id) => {
      const s = completedSummaries.get(id);
      return s ? `- ${id}: ${s}` : "";
    })
    .filter(Boolean);
  return [
    `Subtask ${node.id}: ${node.title}`,
    node.goal,
    deps.length > 0 ? `Completed upstream subtasks:\n${deps.join("\n")}` : "",
    `Overall pipeline goal:\n${baseGoal}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildWorkerLoopRequest(
  rt: DagBuildRuntime,
  cloneDir: string,
  goal: string,
): PipelineBuildLoopRequest {
  const { state, ctx, build } = rt;
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const effort = ctx.opts.effort || role?.effort;
  return {
    repoDir: cloneDir,
    goal,
    testCmd: build.testCmd,
    ...(build.fastCmd ? { fastTestCmd: build.fastCmd } : {}),
    maxIterations: ctx.opts.maxIterations ?? stageCount(state, "build", "max_iterations", 20),
    model: stageModel(state, "build", ctx.opts.model, role?.model),
    ...(ctx.opts.fallbackModel ? { fallbackModel: ctx.opts.fallbackModel } : {}),
    ...(effort ? { effort } : {}),
    local: ctx.opts.noGithub,
    ...loopCostCap(state, ctx, rt.taskCount),
    issueNumber: rt.state.issueNumber,
    ...(build.lockedTests.length > 0 ? { lockedTests: build.lockedTests } : {}),
    lessonRun: { repoRoot: ctx.repoRoot, runId: state.runId },
  };
}

interface DagBuildRuntime {
  readonly state: PipelineState;
  readonly ctx: StageContext;
  readonly build: BuildContext;
  readonly clones: Map<string, string>;
  /** Tasks whose patch changed something. */
  readonly applied: Set<string>;
  /** The run's remaining budget is split evenly between this many worker loops. */
  readonly taskCount: number;
}

function workerFailure(
  node: DagTaskNode,
  started: number,
  now: number,
  error: string,
  costUsd = 0,
): WorkerExecutionOutcome {
  return {
    nodeId: node.id,
    role: node.role,
    ok: false,
    diff: "",
    summary: "",
    costUsd,
    durationMs: Math.max(1, now - started),
    error,
  };
}

async function runDagWorkerInClone(
  rt: DagBuildRuntime,
  node: DagTaskNode,
  completedSummaries: ReadonlyMap<string, string>,
): Promise<WorkerExecutionOutcome> {
  const started = rt.ctx.ports.now();
  const cloneRes = await rt.ctx.ports.handoff.prepare(rt.ctx.repoRoot, rt.build.baseSha);
  if (!cloneRes.ok) {
    return workerFailure(node, started, rt.ctx.ports.now(), cloneRes.error.message);
  }
  rt.clones.set(node.id, cloneRes.value);
  await rt.ctx.ports.handoff.linkDependencies?.(rt.ctx.repoRoot, cloneRes.value);
  const req = buildWorkerLoopRequest(
    rt,
    cloneRes.value,
    buildNodeGoal(rt.build.goal, node, completedSummaries),
  );
  const built = await rt.ctx.ports.loopRunner.runBuildLoop(req);
  if (!built.ok) {
    const { message, usage } = built.error;
    return workerFailure(node, started, rt.ctx.ports.now(), message, usage?.costUsd);
  }
  const diff = rt.ctx.ports.git.diffText
    ? await rt.ctx.ports.git.diffText(cloneRes.value, rt.build.baseSha)
    : "";
  return {
    nodeId: node.id,
    role: node.role,
    ok: true,
    diff,
    summary: built.value.output.slice(0, 400),
    costUsd: built.value.costUsd ?? 0,
    durationMs: Math.max(1, rt.ctx.ports.now() - started),
  };
}

async function applyVerifiedDagPatches(
  rt: DagBuildRuntime,
  patches: readonly WorkerPatch[],
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  for (const patch of patches) {
    const dir = rt.clones.get(patch.nodeId);
    if (!dir) continue;
    const applied = await rt.ctx.ports.handoff.exportAndApply(
      rt.ctx.repoRoot,
      rt.build.baseSha,
      dir,
      `build(${patch.nodeId}): ${rt.state.goal}`,
    );
    if (!applied.ok) return { ok: false, error: applied.error.message };
    if (applied.value.applied) rt.applied.add(patch.nodeId);
  }
  return { ok: true };
}

function makeDagExecutionPorts(rt: DagBuildRuntime): DagExecutionPorts {
  const verifyFn = rt.ctx.ports.intelligence?.verifyHiddenHoldouts;
  return {
    runWorkerNode: (node, completed) => runDagWorkerInClone(rt, node, completed),
    applyPatches: (patches) => applyVerifiedDagPatches(rt, patches),
    ...(verifyFn
      ? {
          authorHiddenHoldout: async (issueId) => ({
            id: `holdout:${issueId}`,
            lockedPaths: [".claude/holdouts/"],
            specContent: "hidden holdout suite",
          }),
          verifyHiddenHoldout: async () => {
            const started = rt.ctx.ports.now();
            const res = await verifyFn(rt.ctx.repoRoot, rt.state.issueNumber || rt.state.runId);
            if (!res) {
              return { passed: true, totalCases: 0, passedCases: 0, output: "", durationMs: 1 };
            }
            return { ...res, durationMs: Math.max(1, rt.ctx.ports.now() - started) };
          },
        }
      : {}),
    now: () => rt.ctx.ports.now(),
  };
}

/**
 * When a multi-task DAG (`>= 2` tasks) exists for the issue, executes concurrent worker waves via
 * `executeTaskDag`, integrates ADR-0011 patches fail-closed, and verifies hidden holdouts.
 * Returns `null` when no multi-task DAG is present so callers fall back to standard `runBuild`.
 */
export async function tryRunFrontierDagBuild(
  state: PipelineState,
  ctx: StageContext,
  build: BuildContext,
): Promise<StageResult | null> {
  const loader = ctx.ports.intelligence?.loadDecomposedDag;
  if (!loader) return null;
  const tasks = await loader(ctx.repoRoot, state.issueNumber || state.runId);
  if (tasks.length < 2) return null;
  const team = resolveTeamPlan(state, ctx);
  const builder = team.roles.find((r) => r.role === "builder");
  const model = stageModel(state, "build", ctx.opts.model, builder?.model);
  const scheduled = scheduleTaskDag(state.issueNumber || state.runId, toDagNodes(tasks, model));
  if (!scheduled.ok) return err({ kind: "failed", message: scheduled.error });
  ctx.emit(
    `  Frontier DAG build: ${tasks.length} tasks across ${scheduled.value.waves.length} waves`,
  );
  const clones = new Map<string, string>();
  const applied = new Set<string>();
  const rt: DagBuildRuntime = { state, ctx, build, clones, applied, taskCount: tasks.length };
  try {
    const report = await executeTaskDag(scheduled.value, makeDagExecutionPorts(rt), {
      maxConcurrency: Math.max(1, Math.min(4, resolveTeamPlan(state, ctx).attempts + 1)),
    });
    const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
    await ctx.ports.artifacts.write(`${artDir}/dag-report.json`, JSON.stringify(report, null, 2));
    const usage = { costUsd: report.totalCostUsd };
    if (!report.ok) {
      const message = report.failureReason ?? "parallel DAG build failed";
      return err({ kind: "failed", message, usage });
    }
    const done = await finishBuild(rt.applied.size > 0, {}, state, ctx, build.lockedTests);
    return alsoSpent(done, usage);
  } finally {
    await Promise.all([...clones.values()].map((d) => ctx.ports.handoff.cleanup(d)));
  }
}
