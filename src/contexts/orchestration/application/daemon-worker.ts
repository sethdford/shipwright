import type { FenceToken } from "../../../shared/kernel/durability";
import { issueRunId } from "../../../shared/kernel/run-signals";
import type { Attempt } from "../../learning";
import type { DaemonPorts, SpawnedJob } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import {
  type ConsecutiveFailureState,
  isRateLimited,
  nextRateLimitState,
  type RateLimitState,
} from "../domain/daemon-health";
import {
  type DaemonIssue,
  isHeld,
  isPriorityLaneIssue,
  type QualityMemory,
  selectPipelineTemplate,
  type TemplateWeight,
} from "../domain/daemon-triage";
import { strengthFor } from "../domain/escalation";
import { fixLoopAllows } from "../domain/flow";
import type { LifeSign } from "../domain/life-sign";
import type { UsageLimitView } from "../domain/usage-limit-pause";
import { claimNext, openPools } from "./daemon-claim";
import { dispatchKey, escalateFailure } from "./daemon-escalate";
import { settleOrphan } from "./daemon-finish";
import { type DispatchHold, noteHold } from "./daemon-hold";
import { appendDaemonEvent, DAEMON_PRIORITY_POOL, issuePool } from "./daemon-journal";
import { stoppedOrder } from "./daemon-orders";
import { retriageAfterResume } from "./daemon-retriage";
import { inTriageOrder, isBlockedIssue } from "./daemon-triage";
import { usageLimitAllowsDispatch } from "./daemon-usage-limit";
import { settleUnneeded } from "./daemon-withdrawn";
import { checkDispatchGates } from "./gates";

const MIN_LEASE_MS = 120_000;

/** Heartbeats come once per poll, so the lease must outlive several polls or it is lost mid-run. */
export const workerLeaseMs = (config: DaemonConfig): number =>
  Math.max(MIN_LEASE_MS, config.pollInterval * 3000);

export interface ActiveWorker {
  readonly fence: FenceToken;
  readonly job: SpawnedJob;
  readonly issue: number;
  readonly title: string;
  readonly template: string;
  readonly retryAttempt: number;
  readonly attempts: readonly Attempt[];
  readonly resume: boolean;
  /** In the lane that starts before every other issue. */
  readonly priorityLane: boolean;
}

export interface WorkerLoopState {
  readonly active: Map<number, ActiveWorker>;
  /** What each running job last did, to notice one that hangs. */
  readonly life: Map<number, LifeSign>;
  /** Why a running job was told to stop, until it has. */
  readonly stopping: Map<number, string>;
  rateLimit: RateLimitState;
  consecutiveFailures: ConsecutiveFailureState;
  effectiveParallel: number;
  /** What the auto-scaler wrote down last, so that it writes only what changed. */
  scale?: string;
  scaledAt?: number;
  /** The daemon's own settings for these cycles, when it tunes itself, and what it said about them. */
  tuned?: DaemonConfig;
  tuning?: string;
  cycles: number;
  /** No patrol is due before this. */
  patrolAt?: number;
  hold: DispatchHold | null;
  /** The usage-limit pause, read from the journal on first use (#119). */
  usageLimit: UsageLimitView | null;
  /** Set when a usage-limit pause ends: the next claim re-ranks the queue by fresh triage. */
  retriage?: boolean;
}

export function createWorkerLoopState(maxParallel: number): WorkerLoopState {
  return {
    active: new Map(),
    life: new Map(),
    stopping: new Map(),
    rateLimit: { consecutiveFailures: 0, backoffUntilSec: 0 },
    consecutiveFailures: { cls: null, count: 0 },
    effectiveParallel: maxParallel,
    cycles: 0,
    hold: null,
    usageLimit: null,
  };
}

interface QueuedIssuePayload {
  readonly issue: number;
  readonly title: string;
  readonly template: string;
  readonly retryAttempt: number;
  readonly attempts: readonly Attempt[];
  readonly resume: boolean;
  readonly priorityLane: boolean;
}

async function enqueueIfEligible(
  ports: DaemonPorts,
  issue: DaemonIssue,
  config: DaemonConfig,
  state: WorkerLoopState,
  quality: QualityMemory | null,
  weights: Readonly<Record<string, TemplateWeight>> | null,
): Promise<boolean> {
  if (state.active.has(issue.number) || isHeld(issue.labels, config.patrol)) return false;
  if (await isBlockedIssue(ports, issue)) return false;
  const priorityLane =
    config.priorityLane && isPriorityLaneIssue(issue.labels, config.priorityLaneLabels);
  const template = selectPipelineTemplate({
    autoTemplate: config.autoTemplate,
    defaultTemplate: config.pipelineTemplate,
    labels: issue.labels,
    templateMap: config.templateMap,
    quality,
    weights: weights ?? undefined,
  });
  const res = await ports.durability.queue.enqueue({
    pool: issuePool(priorityLane),
    runId: issueRunId(issue.number),
    dedupeKey: `issue:${issue.number}:attempt:0`,
    payload: {
      issue: issue.number,
      title: issue.title,
      template,
      priorityLane,
      retryAttempt: 0,
      attempts: [],
    },
  });
  return res.ok;
}

/** Polls GitHub for labeled issues and enqueues eligible work into `WorkQueue`. */
export async function pollAndEnqueueIssues(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: { readonly noGithub: boolean },
): Promise<number> {
  const nowSec = Math.floor(ports.now() / 1000);
  if (opts.noGithub || isRateLimited(state.rateLimit, nowSec)) return 0;
  const listed = await ports.issues.listOpenIssues(config.watchLabel, config.issueLimit);
  if (!listed.ok) {
    state.rateLimit = nextRateLimitState(state.rateLimit, false, nowSec);
    return 0;
  }
  state.rateLimit = nextRateLimitState(state.rateLimit, true, nowSec);
  const [quality, weights] = await Promise.all([
    ports.obs.readQualityMemory(),
    ports.obs.readTemplateWeights(),
  ]);
  let enqueued = 0;
  for (const issue of inTriageOrder(listed.value, config, nowSec)) {
    if (await enqueueIfEligible(ports, issue, config, state, quality, weights)) {
      enqueued += 1;
    }
  }
  return enqueued;
}

function parseQueuedPayload(raw: unknown): QueuedIssuePayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.issue !== "number" || typeof r.title !== "string") return null;
  return {
    issue: r.issue,
    title: r.title,
    template: typeof r.template === "string" ? r.template : "autonomous",
    retryAttempt: typeof r.retryAttempt === "number" ? r.retryAttempt : 0,
    attempts: Array.isArray(r.attempts) ? (r.attempts as Attempt[]) : [],
    resume: r.resume === true,
    priorityLane: r.priorityLane === true,
  };
}

function buildSpawnSpec(item: QueuedIssuePayload, config: DaemonConfig) {
  const tried = config.retryEscalation ? item.attempts : [];
  return {
    issue: item.issue,
    title: item.title,
    template: item.template,
    baseBranch: config.baseBranch,
    ...strengthFor(config, tried),
    fallbackModel: config.fallbackModel,
    skipGates: config.skipGates,
    retryAttempt: item.retryAttempt,
    resume: item.resume,
  };
}

async function spawnAndTrack(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  fence: FenceToken,
  item: QueuedIssuePayload,
  noGithub: boolean,
): Promise<boolean> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      fence,
      dispatchKey("daemon-start", { fence, ...item }),
      item.issue,
      { add: ["in-progress"] },
    );
  }
  // An order to stop was for an earlier job of this issue.
  await stoppedOrder(ports, item.issue);
  const spec = buildSpawnSpec(item, config);
  const spawned = await ports.workers.spawnPipeline(spec);
  if (!spawned.ok) {
    const why = `could not start the pipeline: ${spawned.error.message}`;
    await escalateFailure(ports, config, { fence, ...item }, "spawn", why, noGithub);
    return false;
  }
  const nowIso = new Date(ports.now()).toISOString();
  const data = {
    issue: item.issue,
    title: item.title,
    template: item.template,
    ...{ model: spec.model, effort: spec.effortLevel, pid: spawned.value.pid },
    ...(ports.machine ? { machine: ports.machine } : {}),
  };
  await ports.durability.journal.append(fence, { type: "daemon.spawn", at: nowIso, data });
  await appendDaemonEvent(ports, "daemon.spawn", nowIso, data);
  state.active.set(item.issue, { fence, job: spawned.value, ...item });
  return true;
}

export interface DispatchOptions {
  readonly noGithub: boolean;
  readonly workerId: string;
  readonly onLog?: (line: string) => void;
  /** Takes only issues of the priority lane: the usual slots are full. */
  readonly priorityOnly?: boolean;
}

export type DispatchOutcome = "dispatched" | "skipped" | "empty";

/** Enforces global dispatch gates before claiming from `WorkQueue`, labels fenced, and spawns pipeline. */
export async function claimAndDispatchStep(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<DispatchOutcome> {
  // Daemon-local, before the ADR-0007 gates: a usage limit stops every claim, whatever the gates say.
  if (!(await usageLimitAllowsDispatch(ports, config, state, opts))) return "empty";
  await retriageAfterResume(ports, config, state, { ...opts, leaseMs: workerLeaseMs(config) });
  const preGates = await checkDispatchGates(ports.safety, {
    github: !opts.noGithub,
    retry: 0,
  });
  state.hold = await noteHold(ports, state.hold, preGates, opts.onLog);
  const open = openPools(preGates, ports.machine);
  const pools = opts.priorityOnly ? open.filter((p) => p === DAEMON_PRIORITY_POOL) : open;
  const lease = await claimNext(ports, pools, {
    workerId: opts.workerId,
    leaseMs: workerLeaseMs(config),
    maxActive: state.effectiveParallel + (config.priorityLane ? config.priorityLaneMax : 0),
  });
  if (!lease) return "empty";
  const { fence, payload } = lease;
  const item = parseQueuedPayload(payload);
  if (!item || state.active.has(item.issue)) {
    await ports.durability.queue.complete(fence, "failed");
    return "skipped";
  }
  // The gates above ran for retry 0; only the retry cap depends on the item. Past it is final.
  if (!fixLoopAllows(item.retryAttempt)) {
    const why = `retry ${item.retryAttempt} is over the retry cap`;
    await escalateFailure(ports, config, { fence, ...item }, "retry_cap", why, opts.noGithub);
    return "skipped";
  }
  if (await settleOrphan(ports, config, { fence, ...item }, opts.noGithub)) return "skipped";
  if (await settleUnneeded(ports, config, { fence, ...item }, opts)) return "skipped";
  return (await spawnAndTrack(ports, config, state, fence, item, opts.noGithub))
    ? "dispatched"
    : "skipped";
}

export async function claimAndDispatchOne(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<boolean> {
  return (await claimAndDispatchStep(ports, config, state, opts)) === "dispatched";
}
