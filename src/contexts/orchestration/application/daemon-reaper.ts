import { idempotencyKey } from "../../../shared/kernel/durability";
import {
  type Attempt,
  classifyFailure,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  failureFingerprint,
} from "../../learning";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { trackConsecutiveFailure } from "../domain/daemon-health";
import { formatDuration } from "../domain/daemon-metrics";
import { appendDaemonEvent, DAEMON_ISSUE_POOL } from "./daemon-journal";
import { type ActiveWorker, WORKER_LEASE_MS, type WorkerLoopState } from "./daemon-worker";
import { pause } from "./pause";

async function notifySuccessGithub(
  ports: DaemonPorts,
  config: DaemonConfig,
  worker: ActiveWorker,
): Promise<void> {
  const remove = [
    "in-progress",
    ...(config.onSuccess.removeLabel ? [config.onSuccess.removeLabel] : []),
  ];
  const add = config.onSuccess.addLabel ? [config.onSuccess.addLabel] : [];
  await ports.githubWriter.updateIssueLabels(
    worker.fence,
    idempotencyKey("daemon-success-labels", String(worker.issue), String(worker.retryAttempt)),
    worker.issue,
    { remove, add },
  );
  if (config.onSuccess.closeIssue) {
    await ports.githubWriter.closeIssue(
      worker.fence,
      idempotencyKey("daemon-success-close", String(worker.issue), String(worker.retryAttempt)),
      worker.issue,
    );
  }
}

async function handleSuccessExit(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  durSec: number,
  noGithub: boolean,
): Promise<void> {
  state.consecutiveFailures = { cls: null, count: 0 };
  if (!noGithub) await notifySuccessGithub(ports, config, worker);
  const nowIso = new Date(ports.now()).toISOString();
  const data = {
    issue: worker.issue,
    result: "success",
    duration_s: durSec,
    duration: formatDuration(durSec),
  };
  await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at: nowIso, data });
  await appendDaemonEvent(ports.durability, "daemon.reap", nowIso, data);
  await ports.durability.queue.complete(worker.fence, "succeeded");
}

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

async function escalateFailure(
  ports: DaemonPorts,
  config: DaemonConfig,
  worker: ActiveWorker,
  cls: string,
  reason: string,
  noGithub: boolean,
): Promise<void> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      worker.fence,
      idempotencyKey("daemon-fail-labels", String(worker.issue), String(worker.retryAttempt)),
      worker.issue,
      { remove: ["in-progress"], add: [config.onFailure.addLabel] },
    );
    await ports.githubWriter.commentOnIssue(
      worker.fence,
      idempotencyKey("daemon-fail-comment", String(worker.issue), String(worker.retryAttempt)),
      worker.issue,
      `Shipwright daemon failed on issue #${worker.issue} (${cls}): ${reason}`,
    );
  }
  await ports.durability.queue.complete(worker.fence, "failed");
}

async function handleFailureExit(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  durSec: number,
  logTail: string,
  noGithub: boolean,
): Promise<void> {
  const cls = classifyFailure({ text: logTail });
  const fp = failureFingerprint(cls, logTail);
  const history: Attempt[] = [...worker.attempts, { cls, fingerprint: fp }];
  const policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: Math.max(1, config.maxRetries + 1) };
  const decision = decideRetry(history, policy);
  const nowMs = ports.now();
  const nowIso = new Date(nowMs).toISOString();
  const data = {
    issue: worker.issue,
    result: "failure",
    duration_s: durSec,
    duration: formatDuration(durSec),
    failure_class: cls,
    decision: decision.action,
  };
  await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at: nowIso, data });
  await appendDaemonEvent(ports.durability, "daemon.reap", nowIso, data);
  if (decision.action === "retry" && worker.retryAttempt < config.maxRetries) {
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
    if (polled.state === "running") {
      await ports.durability.queue.heartbeat(worker.fence, WORKER_LEASE_MS);
      continue;
    }
    state.active.delete(issue);
    reaped += 1;
    await ports.workers.cleanupWorktree(worker.job.worktree, worker.job.branch);
    const durSec = Math.max(0, Math.floor(ports.now() / 1000) - worker.job.startedEpochSec);
    if (polled.exitCode === 0) {
      await handleSuccessExit(ports, config, state, worker, durSec, opts.noGithub);
    } else {
      await handleFailureExit(ports, config, state, worker, durSec, polled.logTail, opts.noGithub);
    }
  }
  return reaped;
}
