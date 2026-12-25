/** The `build` stage of an issue that was cut into subtasks: they are built first, in waves (ADR-0073). */
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import { refusedAgain, type StageFailure } from "../domain/stage-usage";
import { type DagTaskNode, scheduleTaskDag } from "../domain/task-dag";
import type { DecomposedTaskSpec, PipelineBuildLoopRequest } from "../pipeline-ports";
import {
  buildSubtasks,
  type SubtaskOutcome,
  type SubtaskPorts,
  type SubtaskReport,
} from "./dag-executor";
import type { BuildContext } from "./pipeline-build-request";
import { branchHasChanges } from "./pipeline-empty-build";
import { loopCostCap } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";

const MAX_WORKERS = 4;
const SUMMARY_CHARS = 400;

interface SubtaskBuild {
  readonly state: PipelineState;
  readonly ctx: StageContext;
  readonly build: BuildContext;
  readonly titles: ReadonlyMap<string, string>;
  /** Each workspace, and the commit that it started from. */
  readonly clones: Map<string, { readonly dir: string; readonly base: string }>;
}

const toNode = (task: DecomposedTaskSpec): DagTaskNode => ({
  id: task.id,
  title: task.title,
  role: "builder",
  goal: task.description || task.title,
  dependsOn: task.dependsOn,
  ownedPaths: task.ownedPaths ?? [],
});

function subtaskGoal(
  { goal, lockedTests }: BuildContext,
  node: DagTaskNode,
  landed: ReadonlyMap<string, string>,
): string {
  const upstream = node.dependsOn.map((id) => `- ${id}: ${landed.get(id)}`);
  const parts = [
    `Subtask ${node.id}: ${node.title}`,
    node.goal,
    "Do this subtask only. Other subtasks of the same goal are built at the same time or later.",
  ];
  if (node.ownedPaths.length > 0)
    parts.push(`Change only these paths: ${node.ownedPaths.join(", ")}`);
  if (lockedTests.length > 0) {
    parts.push(
      `These tests are for the whole goal. They may fail until every subtask is done, and nobody may change them: ${lockedTests.join(", ")}`,
    );
  }
  if (upstream.length > 0) parts.push(`Already in this checkout:\n${upstream.join("\n")}`);
  return [...parts, `The whole goal, for context:\n${goal}`].join("\n\n");
}

/**
 * The locked tests are not named to the loop, because one subtask cannot pass them. Neither is the
 * run: messages of a person and lessons are for the build that sees the whole change.
 */
function subtaskRequest(b: SubtaskBuild, dir: string, goal: string): PipelineBuildLoopRequest {
  const { state, ctx, build } = b;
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
    ...loopCostCap(state, ctx, b.titles.size + 1),
    issueNumber: state.issueNumber,
  };
}

async function buildSubtask(
  b: SubtaskBuild,
  node: DagTaskNode,
  base: string,
  landed: ReadonlyMap<string, string>,
): Promise<SubtaskOutcome> {
  const { repoRoot, ports } = b.ctx;
  const started = ports.now();
  const nothing = { nodeId: node.id, diff: "", summary: "", costUsd: 0 };
  const took = () => ({ durationMs: Math.max(1, ports.now() - started) });
  const clone = await ports.handoff.prepare(repoRoot, base);
  if (!clone.ok) return { ...nothing, ...took(), failure: clone.error };
  const dir = clone.value;
  b.clones.set(node.id, { dir, base });
  await ports.handoff.linkDependencies?.(repoRoot, dir);
  const built = await ports.loopRunner.runBuildLoop(
    subtaskRequest(b, dir, subtaskGoal(b.build, node, landed)),
  );
  if (!built.ok) {
    const costUsd = built.error.usage?.costUsd ?? 0;
    return { ...nothing, ...took(), costUsd, failure: built.error };
  }
  const diff = (await ports.git.diffText?.(dir, base, Number.POSITIVE_INFINITY)) ?? "";
  const summary = `${node.title}. ${built.value.output.slice(-SUMMARY_CHARS)}`;
  return { nodeId: node.id, diff, summary, costUsd: built.value.costUsd ?? 0, ...took() };
}

async function landSubtask(
  { ctx, clones, titles }: SubtaskBuild,
  nodeId: string,
  head: string,
): Promise<Result<string, StageFailure>> {
  const { repoRoot, ports } = ctx;
  const made = clones.get(nodeId);
  if (!made) return err({ kind: "failed", message: "its workspace is gone" });
  let { dir } = made;
  // Another subtask of this wave has landed: the patch is made again for the code as it is now.
  if (made.base !== head) {
    const moved = await ports.handoff.carryOver(repoRoot, made.base, dir, head);
    if (!moved.ok) return moved;
    clones.set(`${nodeId}, carried over`, { dir: moved.value, base: head });
    dir = moved.value;
  }
  const message = `build(${nodeId}): ${titles.get(nodeId)}`;
  const done = await ports.handoff.exportAndApply(repoRoot, head, dir, message);
  return done.ok ? ok(done.value.sha ?? head) : done;
}

const portsOf = (b: SubtaskBuild): SubtaskPorts => ({
  build: (node, base, landed) => buildSubtask(b, node, base, landed),
  land: (nodeId, head) => landSubtask(b, nodeId, head),
  isFinal: (failure) => refusedAgain(failure.agentFailure),
  now: () => b.ctx.ports.now(),
});

/** What the build that follows has to know: what is there already, and what is left to do. */
function handOver(
  goal: string,
  report: SubtaskReport,
  titles: ReadonlyMap<string, string>,
): string {
  const list = (ids: readonly string[]) => ids.map((id) => `- ${id}: ${titles.get(id)}`).join("\n");
  const parts = [goal];
  if (report.landed.length > 0) {
    parts.push(`## Subtasks that are already in this checkout\n${list(report.landed)}`);
  }
  if (report.open.length > 0) {
    const open = report.open.map((o) => `- ${o.nodeId}: ${titles.get(o.nodeId)} (${o.reason})`);
    parts.push(`## Subtasks that are still to do\n${open.join("\n")}`);
  }
  parts.push(
    "Finish what is missing, and make the parts work together as one change. If nothing is missing and every test passes, output one line `ALREADY_DONE: <evidence>`.",
  );
  return parts.join("\n\n");
}

function tell(ctx: StageContext, report: SubtaskReport, count: number): void {
  const pace = `${Math.round(report.wallClockMs / 1000)} s, ${report.speedupRatio}x as fast as one by one`;
  ctx.emit(`  ${report.landed.length} of ${count} subtasks landed (${pace})`);
  for (const { nodeId, reason } of report.open) ctx.emit(`  ⚠ ${nodeId} is left open: ${reason}`);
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
  const load = ctx.ports.intelligence?.loadDecomposedDag;
  const tasks = (await load?.(ctx.repoRoot, issue, parallel)) ?? [];
  if (tasks.length < 2) {
    if (parallel) ctx.emit(`  ⚠ No subtasks are kept for this issue, so it is built in one piece`);
    return ok({ build, costUsd: 0 });
  }
  // A repair or a resumed run goes on with the change that is there.
  if (await branchHasChanges(state, ctx, build.lockedTests)) return ok({ build, costUsd: 0 });
  const dag = scheduleTaskDag(issue, tasks.map(toNode));
  if (!dag.ok) {
    ctx.emit(`  ⚠ The subtasks cannot be put in order (${dag.error}), so it is built in one piece`);
    return ok({ build, costUsd: 0 });
  }
  ctx.emit(`  Building ${tasks.length} subtasks in ${dag.value.waves.length} waves`);
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const b: SubtaskBuild = { state, ctx, build, titles, clones: new Map() };
  try {
    const report = await buildSubtasks(dag.value, build.baseSha, portsOf(b), {
      maxConcurrency: MAX_WORKERS,
      lockedPaths: build.lockedTests,
    });
    const path = `${ctx.repoRoot}/.claude/pipeline-artifacts/subtask-report.json`;
    await ctx.ports.artifacts.write(path, JSON.stringify(report, null, 2));
    tell(ctx, report, tasks.length);
    const costUsd = report.totalCostUsd;
    if (report.refused) return err({ ...report.refused, usage: { costUsd } });
    const goal = handOver(build.goal, report, titles);
    return ok({ build: { ...build, baseSha: report.head, goal }, costUsd });
  } finally {
    await Promise.all([...b.clones.values()].map(({ dir }) => ctx.ports.handoff.cleanup(dir)));
  }
}
