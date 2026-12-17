/**
 * Pure F2 Parallel Multi-Agent DAG Executor with Hidden Holdout Verification.
 * - Authors hidden holdout acceptance specs BEFORE builders run (builders never see holdout paths).
 * - Executes ready DAG waves concurrently in isolated worker workspaces.
 * - Integrates ADR-0011 worker patches fail-closed via `integrateWorkerPatches`.
 * - Verifies integrated checkout against hidden holdout specs in an isolated acceptance workspace.
 */
import {
  integrateWorkerPatches,
  type PatchIntegrationReport,
  type WorkerPatch,
} from "../domain/patch-integrator";
import type { DagTaskNode, ScheduledTaskDag } from "../domain/task-dag";

export interface WorkerExecutionOutcome {
  readonly nodeId: string;
  readonly role: string;
  readonly ok: boolean;
  readonly diff: string;
  readonly summary: string;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface HiddenHoldoutSpec {
  readonly id: string;
  readonly lockedPaths: readonly string[];
  readonly specContent: string;
}

export interface HoldoutVerificationResult {
  readonly passed: boolean;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly output: string;
  readonly durationMs: number;
}

export interface DagExecutionPorts {
  /** Runs one DAG node in its own isolated workspace and exports its ADR-0011 unified diff. */
  runWorkerNode(
    node: DagTaskNode,
    completedSummaries: ReadonlyMap<string, string>,
  ): Promise<WorkerExecutionOutcome>;
  /** Applies verified, conflict-free patches to the trusted checkout. */
  applyPatches(
    patches: readonly WorkerPatch[],
  ): Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Optional hidden holdout author (runs BEFORE builders, in a separate workspace). */
  authorHiddenHoldout?(issueId: string): Promise<HiddenHoldoutSpec>;
  /** Optional hidden holdout verifier (runs AFTER patches are integrated). */
  verifyHiddenHoldout?(spec: HiddenHoldoutSpec): Promise<HoldoutVerificationResult>;
  now(): number;
}

export interface WaveReport {
  readonly waveIndex: number;
  readonly nodeIds: readonly string[];
  readonly parallelCount: number;
  readonly wallClockMs: number;
  readonly outcomes: readonly WorkerExecutionOutcome[];
}

export interface DagExecutionReport {
  readonly ok: boolean;
  readonly issueId: string;
  readonly waves: readonly WaveReport[];
  readonly integration: PatchIntegrationReport;
  readonly holdout?: HoldoutVerificationResult;
  readonly totalCostUsd: number;
  readonly wallClockMs: number;
  readonly sequentialEstimateMs: number;
  readonly speedupRatio: number;
  readonly failureReason?: string;
}

export interface DagExecuteOptions {
  readonly maxConcurrency?: number;
  readonly strictOwnership?: boolean;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx] as T);
    }
  };
  const slots = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: slots }, worker));
  return results;
}

function buildReport(params: {
  ok: boolean;
  issueId: string;
  waves: readonly WaveReport[];
  integration: PatchIntegrationReport;
  holdout?: HoldoutVerificationResult;
  totalCostUsd: number;
  wallClockMs: number;
  sequentialEstimateMs: number;
  failureReason?: string;
}): DagExecutionReport {
  const speedupRatio =
    params.wallClockMs > 0
      ? Number((params.sequentialEstimateMs / params.wallClockMs).toFixed(2))
      : 1;
  return { ...params, speedupRatio };
}

interface WaveExecutionAccum {
  readonly waves: WaveReport[];
  readonly patches: WorkerPatch[];
  readonly totalCostUsd: number;
  readonly sequentialEstimateMs: number;
  readonly failedNode?: WorkerExecutionOutcome;
}

function collectWavePatches(
  outcomes: readonly WorkerExecutionOutcome[],
  nodeMap: ReadonlyMap<string, DagTaskNode>,
  summaries: Map<string, string>,
  patches: WorkerPatch[],
): { cost: number; seqMs: number; failedNode?: WorkerExecutionOutcome } {
  let cost = 0;
  let seqMs = 0;
  for (const outcome of outcomes) {
    cost += outcome.costUsd;
    seqMs += outcome.durationMs;
    summaries.set(outcome.nodeId, outcome.summary);
    const node = nodeMap.get(outcome.nodeId) as DagTaskNode;
    patches.push({
      nodeId: outcome.nodeId,
      role: outcome.role,
      ownedPaths: node.ownedPaths,
      readOnly: node.readOnly,
      diff: outcome.diff,
    });
  }
  return { cost, seqMs, failedNode: outcomes.find((o) => !o.ok) };
}

async function runDagWaves(
  dag: ScheduledTaskDag,
  ports: DagExecutionPorts,
  maxConcurrency: number,
): Promise<WaveExecutionAccum> {
  const nodeMap = new Map(dag.nodes.map((n) => [n.id, n]));
  const waves: WaveReport[] = [];
  const patches: WorkerPatch[] = [];
  const summaries = new Map<string, string>();
  let totalCostUsd = 0;
  let sequentialEstimateMs = 0;

  for (let w = 0; w < dag.waves.length; w++) {
    const waveIds = dag.waves[w] as readonly string[];
    const waveNodes = waveIds.map((id) => nodeMap.get(id) as DagTaskNode);
    const waveStart = ports.now();
    const outcomes = await runWithConcurrency(waveNodes, maxConcurrency, (node) =>
      ports.runWorkerNode(node, summaries),
    );
    waves.push({
      waveIndex: w,
      nodeIds: waveIds,
      parallelCount: waveNodes.length,
      wallClockMs: Math.max(1, ports.now() - waveStart),
      outcomes,
    });
    const acc = collectWavePatches(outcomes, nodeMap, summaries, patches);
    totalCostUsd += acc.cost;
    sequentialEstimateMs += acc.seqMs;
    if (acc.failedNode) {
      return { waves, patches, totalCostUsd, sequentialEstimateMs, failedNode: acc.failedNode };
    }
  }
  return { waves, patches, totalCostUsd, sequentialEstimateMs };
}

function failReport(
  issueId: string,
  run: WaveExecutionAccum,
  integration: PatchIntegrationReport,
  wallClockMs: number,
  failureReason: string,
): DagExecutionReport {
  return buildReport({
    ok: false,
    issueId,
    waves: run.waves,
    integration,
    totalCostUsd: run.totalCostUsd,
    wallClockMs,
    sequentialEstimateMs: run.sequentialEstimateMs,
    failureReason,
  });
}

async function verifyHoldoutAndReport(
  issueId: string,
  ports: DagExecutionPorts,
  run: WaveExecutionAccum,
  integration: PatchIntegrationReport,
  holdoutSpec: HiddenHoldoutSpec | undefined,
  wall: () => number,
): Promise<DagExecutionReport> {
  const holdout =
    holdoutSpec && ports.verifyHiddenHoldout
      ? await ports.verifyHiddenHoldout(holdoutSpec)
      : undefined;
  const ok = holdout ? holdout.passed : true;
  const failureReason = ok
    ? undefined
    : `hidden holdout failed (${holdout?.passedCases}/${holdout?.totalCases})`;
  return buildReport({
    ok,
    issueId,
    waves: run.waves,
    integration,
    holdout,
    totalCostUsd: run.totalCostUsd,
    wallClockMs: wall(),
    sequentialEstimateMs: run.sequentialEstimateMs,
    failureReason,
  });
}

async function finalizeDagPatches(
  dag: ScheduledTaskDag,
  ports: DagExecutionPorts,
  run: WaveExecutionAccum,
  holdoutSpec: HiddenHoldoutSpec | undefined,
  options: DagExecuteOptions,
  wall: () => number,
): Promise<DagExecutionReport> {
  const integration = integrateWorkerPatches(run.patches, {
    strictOwnership: options.strictOwnership ?? true,
    lockedHoldoutPaths: holdoutSpec?.lockedPaths ?? [],
  });
  if (!integration.clean) {
    const reason = `patch integration failed (${integration.conflicts.length} conflicts, ${integration.escapes.length} path escapes)`;
    return failReport(dag.issueId, run, integration, wall(), reason);
  }
  const applied = await ports.applyPatches(integration.orderedPatches);
  if (!applied.ok) {
    const reason = `patch apply failed: ${applied.error ?? "unknown error"}`;
    return failReport(dag.issueId, run, integration, wall(), reason);
  }
  return verifyHoldoutAndReport(dag.issueId, ports, run, integration, holdoutSpec, wall);
}

/** Executes a validated `ScheduledTaskDag` across concurrent waves with ADR-0011 + holdout gates. */
export async function executeTaskDag(
  dag: ScheduledTaskDag,
  ports: DagExecutionPorts,
  options: DagExecuteOptions = {},
): Promise<DagExecutionReport> {
  const startedAt = ports.now();
  const wall = () => Math.max(1, ports.now() - startedAt);
  const holdoutSpec = ports.authorHiddenHoldout
    ? await ports.authorHiddenHoldout(dag.issueId)
    : undefined;
  const run = await runDagWaves(dag, ports, options.maxConcurrency ?? 4);
  if (run.failedNode) {
    return failReport(
      dag.issueId,
      run,
      integrateWorkerPatches([], options),
      wall(),
      `worker "${run.failedNode.nodeId}" failed: ${run.failedNode.error ?? "unknown error"}`,
    );
  }
  return finalizeDagPatches(dag, ports, run, holdoutSpec, options, wall);
}
