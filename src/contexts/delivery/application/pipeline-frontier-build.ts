import type { AdapterError } from "../../../shared/kernel/ports";
import { err, type Result } from "../../../shared/kernel/result";
import type { WorkerPatch } from "../domain/patch-integrator";
import type { PipelineState } from "../domain/pipeline-types";
import { type DagTaskNode, scheduleTaskDag } from "../domain/task-dag";
import type { DecomposedTaskSpec, PipelineBuildLoopRequest } from "../pipeline-ports";
import {
  type DagExecutionPorts,
  executeTaskDag,
  type WorkerExecutionOutcome,
} from "./dag-executor";
import { finishBuild } from "./pipeline-empty-build";
import { resolveTeamPlan, type StageContext, type StageOutcome } from "./pipeline-stage-intake";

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
  state: PipelineState,
  ctx: StageContext,
  cloneDir: string,
  testCmd: string,
  goal: string,
  fastTestCmd?: string,
): PipelineBuildLoopRequest {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const effort = ctx.opts.effort || role?.effort;
  return {
    repoDir: cloneDir,
    goal,
    testCmd,
    ...(fastTestCmd ? { fastTestCmd } : {}),
    maxIterations: ctx.opts.maxIterations ?? 20,
    model: ctx.opts.model || role?.model || "opus",
    ...(effort ? { effort } : {}),
    local: ctx.opts.noGithub,
  };
}

interface DagBuildRuntime {
  readonly state: PipelineState;
  readonly ctx: StageContext;
  readonly baseSha: string;
  readonly testCmd: string;
  readonly fastTestCmd?: string;
  readonly baseGoal: string;
  readonly clones: Map<string, string>;
  /** Tasks whose patch changed something. */
  readonly applied: Set<string>;
}

function workerFailure(
  node: DagTaskNode,
  started: number,
  now: number,
  error: string,
): WorkerExecutionOutcome {
  return {
    nodeId: node.id,
    role: node.role,
    ok: false,
    diff: "",
    summary: "",
    costUsd: 0,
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
  const cloneRes = await rt.ctx.ports.handoff.prepare(rt.ctx.repoRoot, rt.baseSha);
  if (!cloneRes.ok) {
    return workerFailure(node, started, rt.ctx.ports.now(), cloneRes.error.message);
  }
  rt.clones.set(node.id, cloneRes.value);
  const req = buildWorkerLoopRequest(
    rt.state,
    rt.ctx,
    cloneRes.value,
    rt.testCmd,
    buildNodeGoal(rt.baseGoal, node, completedSummaries),
    rt.fastTestCmd,
  );
  const built = await rt.ctx.ports.loopRunner.runBuildLoop(req);
  if (!built.ok) {
    return workerFailure(node, started, rt.ctx.ports.now(), built.error.message);
  }
  const diff = rt.ctx.ports.git.diffText
    ? await rt.ctx.ports.git.diffText(cloneRes.value, rt.baseSha)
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
      rt.baseSha,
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
  baseSha: string,
  testCmd: string,
  baseGoal: string,
  fastTestCmd?: string,
): Promise<Result<StageOutcome, AdapterError> | null> {
  const loader = ctx.ports.intelligence?.loadDecomposedDag;
  if (!loader) return null;
  const tasks = await loader(ctx.repoRoot, state.issueNumber || state.runId);
  if (tasks.length < 2) return null;
  const team = resolveTeamPlan(state, ctx);
  const model = ctx.opts.model || team.roles.find((r) => r.role === "builder")?.model || "opus";
  const scheduled = scheduleTaskDag(state.issueNumber || state.runId, toDagNodes(tasks, model));
  if (!scheduled.ok) return err({ kind: "failed", message: scheduled.error });
  ctx.emit(
    `  Frontier DAG build: ${tasks.length} tasks across ${scheduled.value.waves.length} waves`,
  );
  const clones = new Map<string, string>();
  const applied = new Set<string>();
  const base = { baseSha, testCmd, fastTestCmd, baseGoal };
  const rt: DagBuildRuntime = { state, ctx, ...base, clones, applied };
  try {
    const report = await executeTaskDag(scheduled.value, makeDagExecutionPorts(rt), {
      maxConcurrency: Math.max(1, Math.min(4, resolveTeamPlan(state, ctx).attempts + 1)),
    });
    const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
    await ctx.ports.artifacts.write(`${artDir}/dag-report.json`, JSON.stringify(report, null, 2));
    if (!report.ok) {
      return err({ kind: "failed", message: report.failureReason ?? "parallel DAG build failed" });
    }
    return finishBuild(rt.applied.size > 0, { costUsd: report.totalCostUsd }, state, ctx);
  } finally {
    await Promise.all([...clones.values()].map((d) => ctx.ports.handoff.cleanup(d)));
  }
}
