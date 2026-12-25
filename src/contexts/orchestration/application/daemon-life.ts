import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { checkLife } from "../domain/life-sign";
import { appendDaemonEvent } from "./daemon-journal";
import { stoppedOrder } from "./daemon-orders";
import type { ActiveWorker, WorkerLoopState } from "./daemon-worker";

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** Warns once about a run that went quiet. Answers why it must stop when that lasts too long. */
async function quietTooLong(
  ports: DaemonPorts,
  { health }: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  onLog?: (line: string) => void,
): Promise<string | null> {
  const { issue, job } = worker;
  const mark = health.progressBased ? await ports.workers.lifeMark(job) : null;
  if (mark === null) {
    state.life.delete(issue);
    return null;
  }
  const before = state.life.get(issue) ?? null;
  const { sign, verdict } = checkLife(before, mark, ports.now(), {
    checksBeforeWarn: health.staleChecksBeforeWarn,
    checksBeforeKill: health.staleChecksBeforeKill,
    warnAfterMs: health.staleTimeoutS * 1000,
  });
  state.life.set(issue, sign);
  if (verdict === "alive") return null;
  const quiet = minutes(ports.now() - sign.sinceMs);
  const stuck = verdict === "stuck";
  if (stuck || !sign.warned) {
    state.life.set(issue, { ...sign, warned: true });
    const at = new Date(ports.now()).toISOString();
    const data = { issue, pid: job.pid, no_progress: sign.quietChecks };
    await appendDaemonEvent(ports, stuck ? "daemon.stuck_kill" : "daemon.stalled", at, {
      ...data,
      quiet_min: quiet,
    });
    onLog?.(`#${issue}: no output and no change for ${quiet} min${stuck ? ", stopping it" : ""}`);
  }
  return stuck ? `Stopped: no output and no change for ${quiet} min (health)` : null;
}

/** Why a running job must stop now, or null. Once there is a reason, it stays. */
export async function stopReason(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  worker: ActiveWorker,
  run: { readonly durSec: number; readonly onLog?: (line: string) => void },
): Promise<string | null> {
  const known = state.stopping.get(worker.issue);
  if (known) return known;
  const { hardLimitS } = config.health;
  const tooLong = hardLimitS > 0 && run.durSec > hardLimitS;
  const why =
    (await stoppedOrder(ports, worker.issue)) ??
    (tooLong
      ? `Stopped after ${hardLimitS} s (health.hard_limit_s)`
      : await quietTooLong(ports, config, state, worker, run.onLog));
  if (why) state.stopping.set(worker.issue, why);
  return why;
}
