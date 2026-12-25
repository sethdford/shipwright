/** Builds the parts of one goal in waves of clones, and says what is left for the build that follows. */
import { err, ok, type Result } from "../../../shared/kernel/result";
import { refusedAgain, type StageFailure } from "../domain/stage-usage";
import { type DagTaskNode, scheduleTaskDag } from "../domain/task-dag";
import type { PatchHandoffPort } from "../patch-handoff-port";
import type {
  DecomposedTaskSpec,
  PipelineBuildLoopRequest,
  PipelineLoopRunner,
} from "../pipeline-ports";
import {
  buildSubtasks,
  type SubtaskOutcome,
  type SubtaskPorts,
  type SubtaskReport,
} from "./dag-executor";

export const MAX_WORKERS = 4;
const SUMMARY_CHARS = 400;

/** The goal whose parts are built, where they land, and how one of them is built. */
export interface SubtaskJob {
  readonly id: string;
  readonly goal: string;
  readonly repoRoot: string;
  readonly baseSha: string;
  readonly lockedTests: readonly string[];
  readonly workers: number;
  readonly handoff: PatchHandoffPort;
  readonly loopRunner: PipelineLoopRunner;
  /** The loop that builds one part in the clone `dir`. */
  request(dir: string, goal: string): PipelineBuildLoopRequest;
  diff(dir: string, base: string): Promise<string>;
  now(): number;
  emit(line: string): void;
}

interface Building {
  readonly job: SubtaskJob;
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
  { goal, lockedTests }: SubtaskJob,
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

async function buildSubtask(
  b: Building,
  node: DagTaskNode,
  base: string,
  landed: ReadonlyMap<string, string>,
): Promise<SubtaskOutcome> {
  const { job } = b;
  const { repoRoot, handoff } = job;
  const started = job.now();
  const nothing = { nodeId: node.id, diff: "", summary: "", costUsd: 0 };
  const took = () => ({ durationMs: Math.max(1, job.now() - started) });
  const clone = await handoff.prepare(repoRoot, base);
  if (!clone.ok) return { ...nothing, ...took(), failure: clone.error };
  const dir = clone.value;
  b.clones.set(node.id, { dir, base });
  await handoff.linkDependencies?.(repoRoot, dir);
  const built = await job.loopRunner.runBuildLoop(job.request(dir, subtaskGoal(job, node, landed)));
  if (!built.ok) {
    const costUsd = built.error.usage?.costUsd ?? 0;
    return { ...nothing, ...took(), costUsd, failure: built.error };
  }
  const diff = await job.diff(dir, base);
  const summary = `${node.title}. ${built.value.output.slice(-SUMMARY_CHARS)}`;
  return { nodeId: node.id, diff, summary, costUsd: built.value.costUsd ?? 0, ...took() };
}

async function landSubtask(
  { job, clones, titles }: Building,
  nodeId: string,
  head: string,
): Promise<Result<string, StageFailure>> {
  const { repoRoot, handoff } = job;
  const made = clones.get(nodeId);
  if (!made) return err({ kind: "failed", message: "its workspace is gone" });
  let { dir } = made;
  // Another subtask of this wave has landed: the patch is made again for the code as it is now.
  if (made.base !== head) {
    const moved = await handoff.carryOver(repoRoot, made.base, dir, head);
    if (!moved.ok) return moved;
    clones.set(`${nodeId}, carried over`, { dir: moved.value, base: head });
    dir = moved.value;
  }
  const message = `build(${nodeId}): ${titles.get(nodeId)}`;
  const done = await handoff.exportAndApply(repoRoot, head, dir, message);
  return done.ok ? ok(done.value.sha ?? head) : done;
}

const portsOf = (b: Building): SubtaskPorts => ({
  build: (node, base, landed) => buildSubtask(b, node, base, landed),
  land: (nodeId, head) => landSubtask(b, nodeId, head),
  isFinal: (failure) => refusedAgain(failure.agentFailure),
  now: () => b.job.now(),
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

function tell(emit: SubtaskJob["emit"], report: SubtaskReport, count: number): void {
  const pace = `${Math.round(report.wallClockMs / 1000)} s, ${report.speedupRatio}x as fast as one by one`;
  emit(`  ${report.landed.length} of ${count} subtasks landed (${pace})`);
  for (const { nodeId, reason } of report.open) emit(`  ⚠ ${nodeId} is left open: ${reason}`);
}

export interface BuiltSubtasks {
  readonly report: SubtaskReport;
  /** The whole goal, with what is there already and what is left to do. */
  readonly goal: string;
}

/** Builds the parts, or answers null when they cannot be put in order. */
export async function buildParts(
  job: SubtaskJob,
  tasks: readonly DecomposedTaskSpec[],
): Promise<BuiltSubtasks | null> {
  const dag = scheduleTaskDag(job.id, tasks.map(toNode));
  if (!dag.ok) {
    job.emit(`  ⚠ The subtasks cannot be put in order (${dag.error}), so it is built in one piece`);
    return null;
  }
  job.emit(`  Building ${tasks.length} subtasks in ${dag.value.waves.length} waves`);
  const b: Building = {
    job,
    titles: new Map(tasks.map((t) => [t.id, t.title])),
    clones: new Map(),
  };
  try {
    const report = await buildSubtasks(dag.value, job.baseSha, portsOf(b), {
      maxConcurrency: job.workers,
      lockedPaths: job.lockedTests,
    });
    tell(job.emit, report, tasks.length);
    return { report, goal: handOver(job.goal, report, b.titles) };
  } finally {
    await Promise.all([...b.clones.values()].map(({ dir }) => job.handoff.cleanup(dir)));
  }
}
