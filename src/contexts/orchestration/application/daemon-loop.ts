/** The daemon's life, from its start until somebody stops it, whatever it works on. */
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { cleanupWorkers, runSingleCycle, shouldStop, untilNextPoll } from "./daemon-cycle";
import { onMachine } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { type UpkeepOptions, upkeep } from "./daemon-upkeep";
import { createWorkerLoopState } from "./daemon-worker";

export interface LoopOptions extends UpkeepOptions {
  readonly once?: boolean;
}

/** What a daemon works on: one repository, or those of an organization. */
export interface DaemonWork {
  /** The settings for now; a daemon that tunes itself changes them. */
  config(): DaemonConfig;
  /** How many pipelines run. */
  active(): number;
  /** Looks after the running jobs only; answers how many have ended. */
  reap(): Promise<number>;
  /** One look at jobs, queue and GitHub; answers how many jobs have ended. */
  cycle(): Promise<number>;
  /** What comes after a look: it watches and tunes itself, and patrols when idle. */
  upkeep(reaped: number): Promise<void>;
  /** Ends the running jobs. */
  close(): Promise<void>;
}

export const workerIdOf = ({ runtime, machine }: DaemonPorts): string =>
  onMachine(`daemon-${runtime.currentPid()}`, machine);

export function workOfOneRepo(
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: LoopOptions,
): DaemonWork {
  const state = createWorkerLoopState(config.maxParallel);
  const dispatch = { ...opts, workerId: workerIdOf(ports) };
  const now = () => state.tuned ?? config;
  return {
    config: now,
    active: () => state.active.size,
    reap: () => reapAndHeartbeatActive(ports, config, state, opts),
    cycle: () => runSingleCycle(ports, now(), state, dispatch),
    upkeep: (reaped) => upkeep(ports, config, state, reaped, opts),
    close: () => cleanupWorkers(ports, state, opts.noGithub),
  };
}

/** `--once` starts no more work but sees its own jobs through: nothing else can reap them. */
async function drain(ports: DaemonPorts, work: DaemonWork): Promise<number> {
  let reaped = 0;
  while (work.active() > 0 && !(await shouldStop(ports))) {
    reaped += await work.reap();
    if (work.active() > 0) await untilNextPoll(ports, work.config());
  }
  return reaped;
}

export async function runLoop(
  ports: DaemonPorts,
  work: DaemonWork,
  { once }: LoopOptions,
): Promise<{ readonly cycles: number; readonly reaped: number }> {
  let cycles = 0;
  let total = 0;
  try {
    while (!(await shouldStop(ports))) {
      const reaped = (await work.cycle()) + (once ? await drain(ports, work) : 0);
      total += reaped;
      await work.upkeep(reaped);
      cycles += 1;
      if (once) break;
      await untilNextPoll(ports, work.config());
    }
  } finally {
    await work.close();
    await ports.runtime.removePid();
    await ports.runtime.removeShutdownFlag();
  }
  return { cycles, reaped: total };
}
