import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { loadDaemonConfig } from "./daemon-control";
import { releaseIssue } from "./daemon-escalate";
import {
  appendDaemonEvent,
  DAEMON_CONTROL_STREAM,
  daemonSession,
  onMachine,
} from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { rescale } from "./daemon-scale";
import { upkeep } from "./daemon-upkeep";
import { usageLimitAllowsDispatch } from "./daemon-usage-limit";
import { queueApprovedRuns } from "./daemon-waiting";
import { takeWakes } from "./daemon-wake";
import {
  claimAndDispatchOne,
  createWorkerLoopState,
  type DispatchOptions,
  pollAndEnqueueIssues,
  type WorkerLoopState,
} from "./daemon-worker";

export interface DaemonStartOptions {
  readonly configPath?: string;
  readonly detach: boolean;
  readonly noGithub: boolean;
  readonly once?: boolean;
  readonly onLog?: (line: string) => void;
}

export interface DaemonStartResult {
  readonly mode: "detached" | "stopped";
  readonly cycles: number;
  readonly reaped: number;
}

function validatePreflight(
  preflight: Awaited<ReturnType<DaemonPorts["runtime"]["preflight"]>>,
  noGithub: boolean,
): string | null {
  const missing = preflight.required.filter((t) => !t.ok).map((t) => t.tool);
  if (missing.length > 0) return `Missing required tools: ${missing.join(", ")}`;
  if (!preflight.insideGitRepo) return "Not inside a git repository";
  if (!noGithub && !preflight.ghAuthenticated) {
    return "GitHub CLI not authenticated (run: gh auth login)";
  }
  return null;
}

async function shouldStop(ports: DaemonPorts): Promise<boolean> {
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
async function untilNextPoll(ports: DaemonPorts, config: DaemonConfig): Promise<void> {
  for (let left = config.pollInterval * 1000; left > 0; left -= 1000) {
    await ports.runtime.sleep(Math.min(left, 1000));
    if (await ports.runtime.hasShutdownFlag()) return;
    if (await takeWakes(ports)) return;
  }
}

/** An urgent issue does not wait for a free slot: the lane has a few of its own. */
async function fillPriorityLane(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<void> {
  const most = state.effectiveParallel + (config.priorityLane ? config.priorityLaneMax : 0);
  while (state.active.size >= state.effectiveParallel && state.active.size < most) {
    if (!(await claimAndDispatchOne(ports, config, state, { ...opts, priorityOnly: true }))) return;
  }
}

async function runSingleCycle(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  opts: DispatchOptions,
): Promise<number> {
  const nowIso = new Date(ports.now()).toISOString();
  const reaped = await reapAndHeartbeatActive(ports, config, state, opts);
  await rescale(ports, config, state);
  await queueApprovedRuns(ports, opts.noGithub);
  // A pause that is over ends here, so the triage below picks what comes next, as at a start.
  await usageLimitAllowsDispatch(ports, config, state, opts);
  await pollAndEnqueueIssues(ports, config, state, opts);
  await appendDaemonEvent(ports, "daemon.poll", nowIso, {
    active: state.active.size,
    effective_parallel: state.effectiveParallel,
  });
  while (state.active.size < state.effectiveParallel) {
    const dispatched = await claimAndDispatchOne(ports, config, state, opts);
    if (!dispatched) break;
  }
  await fillPriorityLane(ports, config, state, opts);
  return reaped;
}

async function cleanupWorkers(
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

/** `--once` starts no more work but sees its own jobs through: nothing else can reap them. */
async function drainWorkers(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  noGithub: boolean,
): Promise<number> {
  let reaped = 0;
  while (state.active.size > 0 && !(await shouldStop(ports))) {
    reaped += await reapAndHeartbeatActive(ports, config, state, { noGithub });
    if (state.active.size > 0) await untilNextPoll(ports, config);
  }
  return reaped;
}

async function runLoop(
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: DaemonStartOptions,
): Promise<{ readonly cycles: number; readonly reaped: number }> {
  const state = createWorkerLoopState(config.maxParallel);
  const workerId = onMachine(`daemon-${ports.runtime.currentPid()}`, ports.machine);
  let cycles = 0;
  let totalReaped = 0;
  try {
    while (true) {
      if (await shouldStop(ports)) break;
      const { noGithub, onLog, configPath } = opts;
      const reaped = await runSingleCycle(ports, state.tuned ?? config, state, {
        ...{ noGithub, workerId, onLog },
      });
      const drained = opts.once ? await drainWorkers(ports, config, state, noGithub) : 0;
      totalReaped += reaped + drained;
      await upkeep(ports, config, state, reaped + drained, { noGithub, onLog, configPath });
      cycles += 1;
      if (opts.once) break;
      await untilNextPoll(ports, state.tuned ?? config);
    }
  } finally {
    await cleanupWorkers(ports, state, opts.noGithub);
    await ports.runtime.removePid();
    await ports.runtime.removeShutdownFlag();
  }
  return { cycles, reaped: totalReaped };
}

async function startForeground(
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: DaemonStartOptions,
): Promise<Result<DaemonStartResult, AdapterError>> {
  const lock = await ports.runtime.acquireStartLock();
  if (!lock.ok) return lock;
  try {
    await ports.runtime.removeShutdownFlag();
    const pidWrote = await ports.runtime.writePid(ports.runtime.currentPid());
    if (!pidWrote.ok) return pidWrote;
    await appendDaemonEvent(ports, "daemon.started", new Date(ports.now()).toISOString(), {
      pid: ports.runtime.currentPid(),
      watch_label: config.watchLabel,
      max_parallel: config.maxParallel,
    });
    const outcome = await runLoop(ports, config, opts);
    return ok({ mode: "stopped", ...outcome });
  } finally {
    lock.value();
  }
}

/** A detached daemon says nothing here, so its PID file tells whether it came up. */
async function untilItRuns(ports: DaemonPorts): Promise<Result<DaemonStartResult, AdapterError>> {
  for (let i = 0; i < 40; i++) {
    const pid = await ports.runtime.readPid();
    if (pid !== null && (await ports.runtime.isPidAlive(pid))) {
      return ok({ mode: "detached", cycles: 0, reaped: 0 });
    }
    await ports.runtime.sleep(250);
  }
  const message = "The daemon did not come up. To see why, start it without --detach";
  return err({ kind: "failed", message });
}

/** `shipwright daemon start`: preflight, single-instance lock, detach or durable worker loop. */
export async function runDaemonStart(
  ports: DaemonPorts,
  opts: DaemonStartOptions,
): Promise<Result<DaemonStartResult, AdapterError>> {
  if (ports.testMode) {
    return err({
      kind: "failed",
      message: "Refusing to start daemon while SHIPWRIGHT_TEST_MODE=1",
    });
  }
  const loaded = await loadDaemonConfig(ports, opts.configPath);
  if (!loaded.ok) return loaded;
  const config = loaded.value.config;

  const existingPid = await ports.runtime.readPid();
  if (existingPid !== null && (await ports.runtime.isPidAlive(existingPid))) {
    return err({ kind: "failed", message: `Daemon already running (PID: ${existingPid})` });
  }
  const preflight = await ports.runtime.preflight(config.baseBranch, !opts.noGithub);
  const pfErr = validatePreflight(preflight, opts.noGithub);
  if (pfErr) return err({ kind: "failed", message: pfErr });

  if (opts.detach) {
    const args = ["daemon", "start", ...(opts.noGithub ? ["--no-github"] : [])];
    if (opts.configPath) args.push("--config", opts.configPath);
    if (ports.repo) args.push("--repo", ports.repo);
    const launched = await ports.runtime.launchDetachedTmux(daemonSession(ports), args);
    return launched.ok ? untilItRuns(ports) : launched;
  }
  return startForeground(ports, config, opts);
}
