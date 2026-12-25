import type { Durability, FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { claimStream } from "../../../shared/kernel/stream-lease";
import { finishWork } from "../../../shared/kernel/work-lease";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonEvent } from "../domain/daemon-metrics";

export const DAEMON_EVENTS_STREAM = "daemon:events";
export const DAEMON_CONTROL_STREAM = "daemon:control";
export const DAEMON_ISSUE_POOL = "daemon:issues";
/** Issues with a label of the priority lane: they start before every other issue. */
export const DAEMON_PRIORITY_POOL = "daemon:priority";
export const issuePool = (priorityLane: boolean): string =>
  priorityLane ? DAEMON_PRIORITY_POOL : DAEMON_ISSUE_POOL;
/** Runs that a person let go on: they finish work instead of adding to what waits for a review. */
export const DAEMON_APPROVED_POOL = "daemon:approved";

/**
 * A pool or stream for this machine alone. What needs a process or a worktree of one machine must
 * not be taken by a daemon on another that shares the store.
 */
export const onMachine = (name: string, machine: string): string =>
  machine === "" ? name : `${name}@${machine}`;

/** The tmux session of a daemon that runs in the background. */
export const daemonSession = ({ repo }: Pick<DaemonPorts, "repo">): string =>
  repo ? `sw-daemon-${repo.replaceAll(/[^\w-]/g, "-")}` : "sw-daemon";

const SYSTEM_LEASE_MS = 10_000;

type StreamPorts = Pick<DaemonPorts, "durability" | "runtime">;

/** Runs `fn` under a short-lived `WorkQueue` lease on `streamId` and completes it afterward. */
export async function withDaemonLease<T>(
  { durability, runtime }: StreamPorts,
  streamId: string,
  workerId: string,
  fn: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  const claimed = await claimStream(durability, {
    stream: streamId,
    workerId,
    leaseMs: SYSTEM_LEASE_MS,
    dedupeKey: `${streamId}:${workerId}:${crypto.randomUUID()}`,
    sleep: (ms) => runtime.sleep(ms),
  });
  if (!claimed.ok) return err({ kind: "failed", message: claimed.error.message });
  if (!claimed.value) {
    return err({ kind: "transient", message: `could not claim lease for ${streamId}` });
  }
  return finishWork(durability.queue, claimed.value.fence, fn);
}

/** Appends a daemon system event to `RunJournal` under a short-lived lease. */
export async function appendDaemonEvent(
  ports: StreamPorts,
  type: string,
  atIso: string,
  data: Readonly<Record<string, unknown>>,
  workerId = "daemon",
): Promise<Result<void, AdapterError>> {
  return withDaemonLease(ports, DAEMON_EVENTS_STREAM, workerId, async (fence) => {
    const wrote = await ports.durability.journal.append(fence, { type, at: atIso, data });
    return wrote.ok ? ok(undefined) : err({ kind: "failed", message: wrote.error.message });
  });
}

function tsEpochFor(d: Readonly<Record<string, unknown>>, parsedMs: number) {
  if (typeof d.ts_epoch === "number") return d.ts_epoch;
  if (Number.isFinite(parsedMs)) return Math.floor(parsedMs / 1000);
  return undefined;
}

/** One event of the history as the daemon's metrics, patrol and limits read it. */
export function toDaemonEvent(
  type: string,
  at: string,
  d: Readonly<Record<string, unknown>>,
): DaemonEvent {
  const tsEpoch = tsEpochFor(d, Date.parse(at));
  return {
    type,
    ts: at,
    ...(tsEpoch !== undefined ? { tsEpoch } : {}),
    ...(typeof d.result === "string" ? { result: d.result } : {}),
    ...(typeof d.decision === "string" ? { decision: d.decision } : {}),
    ...(typeof d.duration_s === "number" ? { durationS: d.duration_s } : {}),
    ...(typeof d.stage === "string" ? { stage: d.stage } : {}),
    ...(typeof d.issue === "string" || typeof d.issue === "number" ? { issue: d.issue } : {}),
    ...(typeof d.cycle === "number" ? { cycle: d.cycle } : {}),
    ...(typeof d.self_heal_cycles === "number" ? { selfHealCycles: d.self_heal_cycles } : {}),
    ...(typeof d.passed === "boolean" || typeof d.passed === "string" ? { passed: d.passed } : {}),
  };
}

/** Reads all events from `RunJournal` (`daemon:events`) and converts them to `DaemonEvent`. */
export async function readDaemonJournalEvents(
  durability: Durability,
): Promise<Result<readonly DaemonEvent[], AdapterError>> {
  const res = await durability.journal.read(DAEMON_EVENTS_STREAM);
  if (!res.ok) return err({ kind: "failed", message: res.error.message });
  return ok(res.value.map((e) => toDaemonEvent(e.type, e.at, e.data)));
}
