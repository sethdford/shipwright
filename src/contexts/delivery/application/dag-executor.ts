/**
 * Builds the subtasks of an issue in waves (ADR-0072). The subtasks of a wave are built at the same
 * time, each in a workspace of its own, and land one after the other. The next wave starts from what
 * landed, so a subtask finds the code of the ones it depends on. One that fails, or whose patch does
 * not fit, is left open for the build that follows, and so are the subtasks that depend on it.
 */
import type { Result } from "../../../shared/kernel/result";
import { integrateWorkerPatches, setAside, type WorkerPatch } from "../domain/patch-integrator";
import type { StageFailure } from "../domain/stage-usage";
import type { DagTaskNode, ScheduledTaskDag } from "../domain/task-dag";

export interface SubtaskOutcome {
  readonly nodeId: string;
  readonly diff: string;
  readonly summary: string;
  readonly costUsd: number;
  readonly durationMs: number;
  /** Set when the subtask was not built. */
  readonly failure?: StageFailure;
}

export interface SubtaskPorts {
  /** Builds one subtask on the commit `base`. `landed` holds a summary of each one that has landed. */
  build(
    node: DagTaskNode,
    base: string,
    landed: ReadonlyMap<string, string>,
  ): Promise<SubtaskOutcome>;
  /** Brings a subtask's patch to the branch, whose head is `head`. Answers with the new head. */
  land(nodeId: string, head: string): Promise<Result<string, StageFailure>>;
  /** Why no further subtask should start after this failure, e.g. a refused account. */
  isFinal(failure: StageFailure): boolean;
  now(): number;
}

export interface OpenSubtask {
  readonly nodeId: string;
  readonly reason: string;
}

export interface WaveReport {
  readonly nodeIds: readonly string[];
  readonly wallClockMs: number;
}

export interface SubtaskReport {
  readonly issueId: string;
  readonly waves: readonly WaveReport[];
  readonly landed: readonly string[];
  readonly open: readonly OpenSubtask[];
  /** The branch's commit after the last subtask that landed. */
  readonly head: string;
  readonly totalCostUsd: number;
  readonly wallClockMs: number;
  /** How long the same subtasks would have taken one after the other, compared to this. */
  readonly speedupRatio: number;
  /** Set when the account was refused: nothing more can be built now. */
  readonly refused?: StageFailure;
}

export interface SubtaskOptions {
  readonly maxConcurrency: number;
  /** Files that no subtask may change, such as the locked acceptance tests. */
  readonly lockedPaths: readonly string[];
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const waiting = items.entries();
  const worker = async () => {
    for (const [index, item] of waiting) results[index] = await fn(item);
  };
  const slots = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: slots }, worker));
  return results;
}

/** What has happened so far; each wave adds to it. */
class Progress {
  readonly waves: WaveReport[] = [];
  readonly landed = new Map<string, string>();
  readonly open = new Map<string, string>();
  costUsd = 0;
  workMs = 0;
  refused: StageFailure | undefined;

  constructor(public head: string) {}

  /** Splits off the subtasks whose upstream did not land. */
  ready(nodes: readonly DagTaskNode[]): readonly DagTaskNode[] {
    return nodes.filter((node) => {
      const missing = node.dependsOn.find((id) => !this.landed.has(id));
      if (missing !== undefined) this.open.set(node.id, `it needs ${missing}, which did not land`);
      return missing === undefined;
    });
  }

  count(outcomes: readonly SubtaskOutcome[], ports: SubtaskPorts): void {
    for (const { nodeId, failure, costUsd, durationMs } of outcomes) {
      this.costUsd += costUsd;
      this.workMs += durationMs;
      if (!failure) continue;
      this.open.set(nodeId, failure.message);
      if (ports.isFinal(failure)) this.refused = failure;
    }
  }
}

/** Lands every patch of a wave that keeps to its files and fits to the others. */
async function landWave(
  nodes: readonly DagTaskNode[],
  outcomes: readonly SubtaskOutcome[],
  progress: Progress,
  ports: SubtaskPorts,
  lockedPaths: readonly string[],
): Promise<void> {
  const built = outcomes.filter((o) => !o.failure);
  const patches = built.map(({ nodeId, diff }): WorkerPatch => {
    const node = nodes.find((n) => n.id === nodeId);
    return { nodeId, ownedPaths: node?.ownedPaths ?? [], readOnly: node?.readOnly, diff };
  });
  const refused = setAside(integrateWorkerPatches(patches, { lockedHoldoutPaths: lockedPaths }));
  for (const { nodeId, summary } of built) {
    const why = refused.get(nodeId);
    if (why !== undefined) {
      progress.open.set(nodeId, why);
      continue;
    }
    const landed = await ports.land(nodeId, progress.head);
    if (landed.ok) {
      progress.head = landed.value;
      progress.landed.set(nodeId, summary);
    } else progress.open.set(nodeId, landed.error.message);
  }
}

export async function buildSubtasks(
  dag: ScheduledTaskDag,
  baseSha: string,
  ports: SubtaskPorts,
  options: SubtaskOptions,
): Promise<SubtaskReport> {
  const startedAt = ports.now();
  const progress = new Progress(baseSha);
  for (const wave of dag.waves) {
    const nodes = progress.ready(dag.nodes.filter((n) => wave.includes(n.id)));
    if (nodes.length === 0) continue;
    const waveStart = ports.now();
    const base = progress.head;
    const outcomes = await runWithConcurrency(nodes, options.maxConcurrency, (node) =>
      ports.build(node, base, progress.landed),
    );
    progress.count(outcomes, ports);
    await landWave(nodes, outcomes, progress, ports, options.lockedPaths);
    const wallClockMs = Math.max(1, ports.now() - waveStart);
    progress.waves.push({ nodeIds: nodes.map((n) => n.id), wallClockMs });
    if (progress.refused) break;
  }
  const wallClockMs = Math.max(1, ports.now() - startedAt);
  const { waves, landed, open, head, costUsd, workMs, refused } = progress;
  return {
    issueId: dag.issueId,
    waves,
    landed: [...landed.keys()],
    open: [...open].map(([nodeId, reason]) => ({ nodeId, reason })),
    head,
    totalCostUsd: costUsd,
    wallClockMs,
    speedupRatio: Number((workMs / wallClockMs).toFixed(2)),
    ...(refused ? { refused } : {}),
  };
}
