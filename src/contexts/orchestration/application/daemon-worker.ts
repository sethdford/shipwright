import type { FenceToken } from "../../../shared/kernel/durability";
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
  scoreIssue,
  selectPipelineTemplate,
  sortByPriority,
  type TemplateWeight,
} from "../domain/daemon-triage";
import { fixLoopAllows } from "../domain/flow";
import { dispatchKey, escalateFailure } from "./daemon-escalate";
import { appendDaemonEvent, DAEMON_ISSUE_POOL } from "./daemon-journal";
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
}

export interface WorkerLoopState {
  readonly active: Map<number, ActiveWorker>;
  rateLimit: RateLimitState;
  consecutiveFailures: ConsecutiveFailureState;
  effectiveParallel: number;
}

export function createWorkerLoopState(maxParallel: number): WorkerLoopState {
  return {
    active: new Map(),
    rateLimit: { consecutiveFailures: 0, backoffUntilSec: 0 },
    consecutiveFailures: { cls: null, count: 0 },
    effectiveParallel: maxParallel,
  };
}

interface QueuedIssuePayload {
  readonly issue: number;
  readonly title: string;
  readonly template: string;
  readonly retryAttempt: number;
  readonly attempts: readonly Attempt[];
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
  nowSec: number,
  quality: QualityMemory | null,
  weights: Readonly<Record<string, TemplateWeight>> | null,
): Promise<boolean> {
  if (state.active.has(issue.number) || issue.labels.includes("in-progress")) return false;
  if (await isBlockedByDeps(ports, issue)) return false;
  const score = scoreIssue(issue, { nowEpochSec: nowSec, isBlocked: false }).score;
  const priorityLane =
    config.priorityLane && isPriorityLaneIssue(issue.labels, config.priorityLaneLabels);
  const template = selectPipelineTemplate({
    autoTemplate: config.autoTemplate,
    defaultTemplate: config.pipelineTemplate,
    labels: issue.labels,
    score,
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
    if (await enqueueIfEligible(ports, issue, config, state, nowSec, quality, weights)) {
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
  };
  await ports.durability.journal.append(fence, { type: "daemon.spawn", at: nowIso, data });
  await appendDaemonEvent(ports.durability, "daemon.spawn", nowIso, data);
  state.active.set(item.issue, { fence, job: spawned.value, ...item });
  return true;
}

/**
 * Whether the pipeline an earlier daemon started for this issue is still alive. A daemon that died
 * leaves its lease to expire, and a second pipeline would work in the same worktree. Only trusted
 * up to `health.hardLimitS`, because the system reuses process ids.
 */
async function hasLiveOrphan(
  ports: DaemonPorts,
  config: DaemonConfig,
  issue: number,
): Promise<boolean> {
  const journal = await ports.durability.journal.read(`issue-${issue}`);
  const last = journal.ok
    ? journal.value.filter((e) => e.type === "daemon.spawn" || e.type === "daemon.reap").at(-1)
    : undefined;
  if (last?.type !== "daemon.spawn" || typeof last.data.pid !== "number") return false;
  const ageMs = ports.now() - Date.parse(last.at);
  return ageMs < config.health.hardLimitS * 1000 && ports.runtime.isPidAlive(last.data.pid);
}

/** Enforces global dispatch gates before claiming from `WorkQueue`, labels fenced, and spawns pipeline. */
export async function claimAndDispatchOne(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: { readonly noGithub: boolean; readonly workerId: string },
): Promise<boolean> {
  const preGates = await checkDispatchGates(ports.safety, {
    github: !opts.noGithub,
    retry: 0,
  });
  if (!preGates.allowed) return false;
  const claimed = await ports.durability.queue.claim(
    DAEMON_ISSUE_POOL,
    opts.workerId,
    workerLeaseMs(config),
    { maxActive: state.effectiveParallel },
  );
  if (!claimed.ok || !claimed.value) return false;
  const { fence, payload } = claimed.value;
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
  // The lease stays held, so the issue is looked at again when it expires.
  if (await hasLiveOrphan(ports, config, item.issue)) return false;
  return spawnAndTrack(ports, config, state, fence, item, opts.noGithub);
}
