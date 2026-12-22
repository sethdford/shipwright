import {
  type Attempt,
  classifyFailure,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  failureFingerprint,
} from "../../learning";
import type { DaemonPorts, JobPollResult } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { trackConsecutiveFailure } from "../domain/daemon-health";
import { formatDuration } from "../domain/daemon-metrics";
import { dispatchKey, escalateFailure } from "./daemon-escalate";
import { appendDaemonEvent, DAEMON_ISSUE_POOL } from "./daemon-journal";
import { type ActiveWorker, type WorkerLoopState, workerLeaseMs } from "./daemon-worker";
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
    dispatchKey("daemon-success-labels", worker),
    worker.issue,
    { remove, add },
  );
  if (config.onSuccess.closeIssue) {
    await ports.githubWriter.closeIssue(
      worker.fence,
      dispatchKey("daemon-success-close", worker),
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
  const policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: Math.max(1, config.maxRetries + 1) };
  const decision = decideRetry(history, policy);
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

/**
 * The pipeline stopped for a person. That is neither a success nor a failure: the issue leaves the
 * queue without `pipeline/complete`, and the worktree stays, because `pipeline resume` needs it.
 */
async function handleWaitingExit(
  ports: DaemonPorts,
  config: DaemonConfig,
  worker: ActiveWorker,
  stage: string,
  durSec: number,
  noGithub: boolean,
): Promise<void> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      worker.fence,
      dispatchKey("daemon-waiting-labels", worker),
      worker.issue,
      { remove: ["in-progress", config.watchLabel], add: [] },
    );
    await ports.githubWriter.commentOnIssue(
      worker.fence,
      dispatchKey("daemon-waiting-comment", worker),
      worker.issue,
      waitingComment(worker, stage, config.watchLabel),
    );
  }
  const at = new Date(ports.now()).toISOString();
  const data = {
    issue: worker.issue,
    result: "waiting",
    stage,
    duration_s: durSec,
    duration: formatDuration(durSec),
  };
  await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at, data });
  await appendDaemonEvent(ports.durability, "daemon.reap", at, data);
  await ports.durability.queue.complete(worker.fence, "succeeded");
}

function waitingComment(worker: ActiveWorker, stage: string, watchLabel: string): string {
  const folder = worker.job.worktree.split("/").at(-1);
  return [
    `The pipeline for issue #${worker.issue} is waiting for a person to approve its \`${stage}\` stage.`,
    ...(stage === "merge" ? ["A comment on the pull request says why."] : []),
    "",
    `To go on, run this on the machine of the daemon, in the \`${folder}\` folder of its worktrees:`,
    "",
    "```",
    `shipwright pipeline approve ${stage}`,
    "shipwright pipeline resume",
    "```",
    "",
    `To start over instead, add the \`${watchLabel}\` label.`,
  ].join("\n");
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
    return handleWaitingExit(ports, config, worker, polled.waitingAt, durSec, noGithub);
  }
  await ports.workers.cleanupWorktree(worker.job.worktree, worker.job.branch);
  if (polled.exitCode === 0) {
    return handleSuccessExit(ports, config, state, worker, durSec, noGithub);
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
