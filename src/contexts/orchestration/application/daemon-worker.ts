import type { FenceToken, Lease } from "../../../shared/kernel/durability";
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
  extractIssueDependencies,
  isPriorityLaneIssue,
  type QualityMemory,
  selectPipelineTemplate,
  sortByPriority,
  type TemplateWeight,
} from "../domain/daemon-triage";
import { fixLoopAllows } from "../domain/flow";
import type { LifeSign } from "../domain/life-sign";
import type { UsageLimitView } from "../domain/usage-limit-pause";
import { dispatchKey, escalateFailure } from "./daemon-escalate";
import { settleOrphan } from "./daemon-finish";
import { type DispatchHold, noteHold } from "./daemon-hold";
import {
  appendDaemonEvent,
  DAEMON_APPROVED_POOL,
  DAEMON_ISSUE_POOL,
  onMachine,
} from "./daemon-journal";
import { retriageAfterResume } from "./daemon-retriage";
import { usageLimitAllowsDispatch } from "./daemon-usage-limit";
import { goesOnElsewhere } from "./daemon-waiting";
import { checkDispatchGates, type GatesReport } from "./gates";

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
}

async function isBlockedByDeps(ports: DaemonPorts, issue: DaemonIssue): Promise<boolean> {
  const deps = extractIssueDependencies(`${issue.title} ${issue.body}`);
  for (const dep of deps) {
    const res = await ports.issues.isIssueClosed(dep);
    if (!res.ok || !res.value) return true;
  }
  return false;
}

async function enqueueIfEligible(
  ports: DaemonPorts,
  issue: DaemonIssue,
  config: DaemonConfig,
  state: WorkerLoopState,
  quality: QualityMemory | null,
  weights: Readonly<Record<string, TemplateWeight>> | null,
): Promise<boolean> {
  if (state.active.has(issue.number) || issue.labels.includes("in-progress")) return false;
  if (await isBlockedByDeps(ports, issue)) return false;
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
    pool: DAEMON_ISSUE_POOL,
    runId: `issue-${issue.number}`,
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
  for (const issue of sortByPriority(listed.value, config.priorityLabels)) {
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
  };
}

function buildSpawnSpec(item: QueuedIssuePayload, config: DaemonConfig) {
  return {
    issue: item.issue,
    title: item.title,
    template: item.template,
    baseBranch: config.baseBranch,
    model: config.model,
    effortLevel: config.effortLevel,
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
  const spawned = await ports.workers.spawnPipeline(buildSpawnSpec(item, config));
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
    pid: spawned.value.pid,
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
}

/**
 * What the gates let start, first choice first. The review limit is about new pull requests, so a
 * run that a person approved goes on although it is reached; every other closed gate stops both.
 */
function openPools({ allowed, results }: GatesReport, machine: string): readonly string[] {
  const approved = onMachine(DAEMON_APPROVED_POOL, machine);
  if (allowed) return [approved, DAEMON_ISSUE_POOL];
  const last = results.at(-1);
  const full = last?.gate === "review_wip" && last.verdict === "blocked";
  return full ? [approved] : [];
}

async function claimNext(
  { durability, machine }: DaemonPorts,
  pools: readonly string[],
  config: DaemonConfig,
  { workerId, maxActive }: { readonly workerId: string; readonly maxActive: number },
): Promise<Lease | null> {
  // `max_parallel` is per daemon. A shared pool also counts the work of the other machines, so there
  // only the number of jobs this daemon runs keeps the limit (`runSingleCycle`).
  const limits = machine === "" ? { maxActive } : undefined;
  for (const pool of pools) {
    const claimed = await durability.queue.claim(pool, workerId, workerLeaseMs(config), limits);
    if (claimed.ok && claimed.value) return claimed.value;
  }
  return null;
}

/** Enforces global dispatch gates before claiming from `WorkQueue`, labels fenced, and spawns pipeline. */
export async function claimAndDispatchOne(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<boolean> {
  // Daemon-local, before the ADR-0007 gates: a usage limit stops every claim, whatever the gates say.
  if (!(await usageLimitAllowsDispatch(ports, config, state, opts))) return false;
  await retriageAfterResume(ports, config, state, { ...opts, leaseMs: workerLeaseMs(config) });
  const preGates = await checkDispatchGates(ports.safety, {
    github: !opts.noGithub,
    retry: 0,
  });
  state.hold = await noteHold(ports, state.hold, preGates, opts.onLog);
  const lease = await claimNext(ports, openPools(preGates, ports.machine), config, {
    workerId: opts.workerId,
    maxActive: state.effectiveParallel,
  });
  if (!lease) return false;
  const { fence, payload } = lease;
  const item = parseQueuedPayload(payload);
  if (!item || state.active.has(item.issue)) {
    await ports.durability.queue.complete(fence, "failed");
    return false;
  }
  // The gates above ran for retry 0; only the retry cap depends on the item. Past it is final.
  if (!fixLoopAllows(item.retryAttempt)) {
    const why = `retry ${item.retryAttempt} is over the retry cap`;
    await escalateFailure(ports, config, { fence, ...item }, "retry_cap", why, opts.noGithub);
    return false;
  }
  if (await settleOrphan(ports, config, { fence, ...item }, opts.noGithub)) return false;
  if (item.resume && (await goesOnElsewhere(ports, item.issue))) {
    await ports.durability.queue.complete(fence, "succeeded");
    return false;
  }
  return spawnAndTrack(ports, config, state, fence, item, opts.noGithub);
}
