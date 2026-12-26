/** One look of the daemon at its jobs, its queue and GitHub, for one repository. */
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { releaseIssue } from "./daemon-escalate";
import { appendDaemonEvent, DAEMON_CONTROL_STREAM, onMachine } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { rescale } from "./daemon-scale";
import { usageLimitAllowsDispatch } from "./daemon-usage-limit";
import { queueApprovedRuns } from "./daemon-waiting";
import { takeWakes } from "./daemon-wake";
import {
  claimAndDispatchStep,
  type DispatchOptions,
  pollAndEnqueueIssues,
  type WorkerLoopState,
} from "./daemon-worker";

export async function shouldStop(ports: DaemonPorts): Promise<boolean> {
  if (await ports.runtime.hasShutdownFlag()) return true;
  const control = onMachine(DAEMON_CONTROL_STREAM, ports.machine);
  for (;;) {
    const sig = await ports.durability.signals.take(control, "shutdown");
    if (!sig.ok || sig.value === null) return false;
    // `daemon stop` names the process it means: one that an earlier daemon never read is dropped.
    const pid = (sig.value.payload as { readonly pid?: unknown } | null)?.pid;
    if (pid === undefined || pid === ports.runtime.currentPid()) return true;
  }
}

/** Waits for the next poll, and notices `daemon stop` or a wake within a second. */
export async function untilNextPoll(ports: DaemonPorts, config: DaemonConfig): Promise<void> {
  for (let left = config.pollInterval * 1000; left > 0; left -= 1000) {
    await ports.runtime.sleep(Math.min(left, 1000));
    if (await ports.runtime.hasShutdownFlag()) return;
    if (await takeWakes(ports)) return;
  }
}

const MAX_SKIPS_PER_CYCLE = 16;

/** An urgent issue does not wait for a free slot: the lane has a few of its own. */
async function fillPriorityLane(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<void> {
  const most = state.effectiveParallel + (config.priorityLane ? config.priorityLaneMax : 0);
  let skips = 0;
  while (state.active.size >= state.effectiveParallel && state.active.size < most) {
    const out = await claimAndDispatchStep(ports, config, state, { ...opts, priorityOnly: true });
    if (out === "empty" || (out === "skipped" && ++skips >= MAX_SKIPS_PER_CYCLE)) return;
  }
}

export async function runSingleCycle(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<number> {
  const nowIso = new Date(ports.now()).toISOString();
  const reaped = await reapAndHeartbeatActive(ports, config, state, opts);
  await queueApprovedRuns(ports, opts.noGithub);
  // A pause that is over ends here, so the triage below picks what comes next, as at a start.
  await usageLimitAllowsDispatch(ports, config, state, opts);
  await pollAndEnqueueIssues(ports, config, state, opts);
  // After the poll, since a fleet shares its workers by what waits.
  await rescale(ports, config, state);
  await appendDaemonEvent(ports, "daemon.poll", nowIso, {
    active: state.active.size,
    effective_parallel: state.effectiveParallel,
  });
  let skips = 0;
  while (state.active.size < state.effectiveParallel) {
    const out = await claimAndDispatchStep(ports, config, state, opts);
    if (out === "empty" || (out === "skipped" && ++skips >= MAX_SKIPS_PER_CYCLE)) break;
  }
  await fillPriorityLane(ports, config, state, opts);
  return reaped;
}

export async function cleanupWorkers(
  ports: DaemonPorts,
  state: WorkerLoopState,
  noGithub: boolean,
): Promise<void> {
  for (const worker of state.active.values()) {
    await ports.workers.killJob(worker.job);
    // Approved work is kept: its lease runs out, and the next daemon goes on with it.
    if (worker.resume) continue;
    await ports.workers.cleanupWorktree(worker.job.worktree, worker.job.branch);
    const data = { issue: worker.issue, result: "stopped" };
    const at = new Date(ports.now()).toISOString();
    await ports.durability.journal.append(worker.fence, { type: "daemon.reap", at, data });
    await releaseIssue(ports, worker, noGithub);
  }
  state.active.clear();
}
