import { retryAllowed } from "../../../shared/kernel/verified-core";
import {
  type Attempt,
  classifyFailure,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  failureFingerprint,
  type RetryDecision,
} from "../../learning";
import type { DaemonPorts, JobPollResult } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { trackConsecutiveFailure } from "../domain/daemon-health";
import { formatDuration } from "../domain/daemon-metrics";
import { DEFAULT_FLOW_POLICY } from "../domain/flow";
import { escalateFailure } from "./daemon-escalate";
import { finishIssue, leaveWaiting } from "./daemon-finish";
import { appendDaemonEvent, DAEMON_ISSUE_POOL } from "./daemon-journal";
import { type ActiveWorker, type WorkerLoopState, workerLeaseMs } from "./daemon-worker";
import { pause } from "./pause";

async function scheduleRetry(
  ports: DaemonPorts,
  worker: ActiveWorker,
  history: readonly Attempt[],
  delayMs: number,
  nowMs: number,
): Promise<void> {
  await ports.durability.queue.complete(worker.fence, "failed");
  await ports.durability.queue.enqueue({
    pool: DAEMON_ISSUE_POOL,
    runId: `issue-${worker.issue}`,
    dedupeKey: `issue:${worker.issue}:attempt:${worker.retryAttempt + 1}`,
    ...(delayMs > 0 ? { notBefore: nowMs + delayMs } : {}),
    payload: {
      issue: worker.issue,
      title: worker.title,
      template: worker.template,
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

async function handleFailureExit(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  durSec: number,
  logTail: string,
  overLimit: boolean,
  noGithub: boolean,
): Promise<void> {
  const cls = classifyFailure(overLimit ? { kind: "timeout" } : { text: logTail });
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
  };
  await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at: nowIso, data });
  await appendDaemonEvent(ports.durability, "daemon.reap", nowIso, data);
  if (decision.action === "retry") {
    await scheduleRetry(ports, worker, history, decision.delayMs, nowMs);
  } else {
    await escalateFailure(ports, config, worker, cls, decision.reason, noGithub);
  }
  const tracked = trackConsecutiveFailure(state.consecutiveFailures, cls);
  state.consecutiveFailures = tracked.next;
  if (tracked.shouldAutoPause) {
    await pause(
      ports.safety,
      `daemon auto-paused after ${tracked.next.count} consecutive ${cls} failures`,
    );
  }
}

async function reapExited(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  polled: Extract<JobPollResult, { state: "exited" }>,
  run: { readonly durSec: number; readonly overLimit: boolean; readonly noGithub: boolean },
): Promise<void> {
  const { durSec, overLimit, noGithub } = run;
  if (polled.exitCode === 0 && polled.waitingAt) {
    const waiting = { stage: polled.waitingAt, worktree: worker.job.worktree };
    return leaveWaiting(ports, config, worker, waiting, durSec, noGithub);
  }
  await ports.workers.cleanupWorktree(worker.job.worktree, worker.job.branch);
  if (polled.exitCode === 0) {
    state.consecutiveFailures = { cls: null, count: 0 };
    return finishIssue(ports, config, worker, durSec, noGithub);
  }
  const why = `Stopped after ${config.health.hardLimitS} s (health.hard_limit_s)`;
  const log = overLimit ? why : polled.logTail;
  return handleFailureExit(ports, config, state, worker, durSec, log, overLimit, noGithub);
}

/** Heartbeats running jobs and reaps finished ones with fenced GitHub updates and retries. */
export async function reapAndHeartbeatActive(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: { readonly noGithub: boolean },
): Promise<number> {
  let reaped = 0;
  for (const [issue, worker] of [...state.active.entries()]) {
    const polled = await ports.workers.pollJob(worker.job);
    const durSec = Math.max(0, Math.floor(ports.now() / 1000) - worker.job.startedEpochSec);
    const overLimit = config.health.hardLimitS > 0 && durSec > config.health.hardLimitS;
    if (polled.state === "running") {
      await ports.durability.queue.heartbeat(worker.fence, workerLeaseMs(config));
      // Reaped as a failure once it has stopped, so that nothing still writes in its worktree.
      if (overLimit) await ports.workers.killJob(worker.job);
      continue;
    }
    state.active.delete(issue);
    reaped += 1;
    await reapExited(ports, config, state, worker, polled, { durSec, overLimit, ...opts });
  }
  return reaped;
}
