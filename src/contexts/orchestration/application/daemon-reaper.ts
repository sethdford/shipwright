import { issueRunId, stoppedByPerson } from "../../../shared/kernel/run-signals";
import { formatDuration } from "../../../shared/kernel/text";
import { usageLimitMarked } from "../../../shared/kernel/usage-limit-line";
import { retryAllowed } from "../../../shared/kernel/verified-core";
import {
  type Attempt,
  classifyFailure,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  failureFingerprint,
  type RetryDecision,
  spreadDelay,
} from "../../learning";
import type { DaemonPorts, JobPollResult } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { trackConsecutiveFailure } from "../domain/daemon-health";
import { DEFAULT_FLOW_POLICY } from "../domain/flow";
import { detectUsageLimit, type UsageLimitHit } from "../domain/usage-limit";
import { resumeTime } from "../domain/usage-limit-pause";
import { endStoppedRun, escalateFailure } from "./daemon-escalate";
import { finishIssue, leaveWaiting } from "./daemon-finish";
import { appendDaemonEvent, issuePool } from "./daemon-journal";
import { stopReason } from "./daemon-life";
import { stoppedOrder } from "./daemon-orders";
import { noteUsageLimitHit } from "./daemon-usage-limit";
import { type ActiveWorker, type WorkerLoopState, workerLeaseMs } from "./daemon-worker";
import { pause } from "./pause";

const nextAttemptKey = (worker: ActiveWorker): string =>
  `issue:${worker.issue}:attempt:${worker.retryAttempt + 1}`;

async function scheduleRetry(
  ports: DaemonPorts,
  worker: ActiveWorker,
  history: readonly Attempt[],
  delayMs: number,
  nowMs: number,
): Promise<void> {
  await ports.durability.queue.complete(worker.fence, "failed");
  await ports.durability.queue.enqueue({
    pool: issuePool(worker.priorityLane),
    runId: issueRunId(worker.issue),
    dedupeKey: nextAttemptKey(worker),
    ...(delayMs > 0 ? { notBefore: nowMs + delayMs } : {}),
    payload: {
      issue: worker.issue,
      title: worker.title,
      template: worker.template,
      priorityLane: worker.priorityLane,
      retryAttempt: worker.retryAttempt + 1,
      attempts: history,
    },
  });
}

/** The failure says whether a retry can help; the proved rule says whether one is left (ADR-0046). */
function decideNextStart(
  { retryAttempt }: ActiveWorker,
  history: readonly Attempt[],
  { maxRetries }: DaemonConfig,
): RetryDecision {
  const policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: Math.max(1, maxRetries + 1) };
  const decision = decideRetry(history, policy);
  if (decision.action === "escalate") return decision;
  if (retryAllowed(retryAttempt, maxRetries, DEFAULT_FLOW_POLICY.fixLoopCap)) return decision;
  return { action: "escalate", reason: `retry ${retryAttempt + 1} is over the retry cap` };
}

interface ReapOptions {
  readonly noGithub: boolean;
  readonly onLog?: (line: string) => void;
}

/** The usage limit the pipeline said stopped it, on its own line; never free log text (#119). */
function usageLimitOf(logTail: string, nowMs: number): UsageLimitHit | null {
  const marked = usageLimitMarked(logTail);
  if (marked === null) return null;
  return detectUsageLimit(marked, nowMs) ?? { resumeAt: null, snippet: marked.slice(0, 200) };
}

/** A usage limit pauses the daemon; anything else counts toward the consecutive-failure pause. */
async function afterFailure(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  cls: string,
  limit: (UsageLimitHit & { readonly issue: number }) | null,
  opts: ReapOptions,
): Promise<void> {
  if (limit) return noteUsageLimitHit(ports, config, state, limit, opts);
  const tracked = trackConsecutiveFailure(state.consecutiveFailures, cls);
  state.consecutiveFailures = tracked.next;
  if (tracked.shouldAutoPause) {
    await pause(
      ports.safety,
      `daemon auto-paused after ${tracked.next.count} consecutive ${cls} failures`,
    );
  }
}

async function handleFailureExit(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  durSec: number,
  logTail: string,
  stopped: boolean,
  opts: ReapOptions,
): Promise<void> {
  const limit = stopped ? null : usageLimitOf(logTail, ports.now());
  const cls = classifyFailure(stopped ? { kind: "timeout" } : { text: logTail });
  const attempt: Attempt = { cls, fingerprint: failureFingerprint(cls, logTail) };
  const history = [...worker.attempts, attempt];
  const decision = decideNextStart(worker, history, config);
  const nowMs = ports.now();
  const nowIso = new Date(nowMs).toISOString();
  const data = {
    ...{ issue: worker.issue, result: "failure" },
    ...{ duration_s: durSec, duration: formatDuration(durSec) },
    failure_class: cls,
    decision: decision.action,
    ...(limit ? { usage_limit: true } : {}),
  };
  await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at: nowIso, data });
  await appendDaemonEvent(ports, "daemon.reap", nowIso, data);
  // The usage-limit pause decides when work starts again; the retry waits for it too.
  const resumeMs = limit
    ? Date.parse(resumeTime(limit, nowMs, config.usageLimitFallbackS)) - nowMs
    : 0;
  if (decision.action === "retry") {
    const delayMs = Math.max(spreadDelay(decision.delayMs, nextAttemptKey(worker)), resumeMs);
    await scheduleRetry(ports, worker, history, delayMs, nowMs);
  } else {
    await escalateFailure(ports, config, worker, cls, decision.reason, opts.noGithub, logTail);
  }
  const hit = limit ? { ...limit, issue: worker.issue } : null;
  await afterFailure(ports, config, state, cls, hit, opts);
}

async function reapExited(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  polled: Extract<JobPollResult, { state: "exited" }>,
  run: { readonly durSec: number; readonly stopped: string | null } & ReapOptions,
): Promise<void> {
  const { durSec, stopped, noGithub } = run;
  if (polled.exitCode === 0 && polled.waitingAt) {
    const waiting = { stage: polled.waitingAt, worktree: worker.job.worktree };
    return leaveWaiting(ports, config, worker, waiting, durSec, noGithub);
  }
  await ports.workers.cleanupWorktree(worker.job.worktree, worker.job.branch);
  if (polled.exitCode === 0) {
    state.consecutiveFailures = { cls: null, count: 0 };
    return finishIssue(ports, config, worker, durSec, noGithub);
  }
  // The dashboard ends the process itself, right after the order: then the order is still there.
  const log = stopped ?? (await stoppedOrder(ports, worker.issue)) ?? polled.logTail;
  const reason = stoppedByPerson.last(log);
  if (reason !== null) return endStoppedRun(ports, config, worker, { reason, durSec }, noGithub);
  return handleFailureExit(ports, config, state, worker, durSec, log, stopped !== null, run);
}

/** Heartbeats running jobs and reaps finished ones with fenced GitHub updates and retries. */
export async function reapAndHeartbeatActive(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: ReapOptions,
): Promise<number> {
  let reaped = 0;
  for (const [issue, worker] of [...state.active.entries()]) {
    const polled = await ports.workers.pollJob(worker.job);
    const durSec = Math.max(0, Math.floor(ports.now() / 1000) - worker.job.startedEpochSec);
    if (polled.state === "running") {
      const hb = await ports.durability.queue.heartbeat(worker.fence, workerLeaseMs(config));
      if (!hb.ok) {
        opts.onLog?.(`✗ Lost lease for #${issue} (${hb.error.message}); stopping local worker`);
        await ports.workers.killJob(worker.job);
        continue;
      }
      // Reaped as a failure once it has stopped, so that nothing still writes in its worktree.
      const why = await stopReason(ports, config, state, worker, { durSec, onLog: opts.onLog });
      if (why) await ports.workers.killJob(worker.job);
      continue;
    }
    const stopped = state.stopping.get(issue) ?? null;
    for (const kept of [state.active, state.life, state.stopping]) kept.delete(issue);
    reaped += 1;
    await reapExited(ports, config, state, worker, polled, { durSec, stopped, ...opts });
  }
  return reaped;
}
