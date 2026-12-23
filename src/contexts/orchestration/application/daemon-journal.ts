import type { Durability, FenceToken, JournalEntry } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonEvent } from "../domain/daemon-metrics";

export const DAEMON_EVENTS_STREAM = "daemon:events";
export const DAEMON_CONTROL_STREAM = "daemon:control";
export const DAEMON_ISSUE_POOL = "daemon:issues";
/** Runs that a person let go on: they finish work instead of adding to what waits for a review. */
export const DAEMON_APPROVED_POOL = "daemon:approved";

const SYSTEM_LEASE_MS = 10_000;

/** Runs `fn` under a short-lived `WorkQueue` lease on `streamId` and completes it afterward. */
export async function withDaemonLease<T>(
  durability: Durability,
  streamId: string,
  workerId: string,
  fn: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  const enq = await durability.queue.enqueue({
    pool: streamId,
    runId: streamId,
    dedupeKey: `${streamId}:${workerId}:${crypto.randomUUID()}`,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate") {
    return err({ kind: "failed", message: enq.error.message });
  }
  const claimed = await durability.queue.claim(streamId, workerId, SYSTEM_LEASE_MS);
  if (!claimed.ok) return err({ kind: "failed", message: claimed.error.message });
  if (!claimed.value) {
    return err({ kind: "transient", message: `could not claim lease for ${streamId}` });
  }
  let outcome: "succeeded" | "failed" = "failed";
  try {
    const res = await fn(claimed.value.fence);
    outcome = res.ok ? "succeeded" : "failed";
    return res;
  } finally {
    await durability.queue.complete(claimed.value.fence, outcome);
  }
}

/** Appends a daemon system event to `RunJournal` under a short-lived lease. */
export async function appendDaemonEvent(
  durability: Durability,
  type: string,
  atIso: string,
  data: Readonly<Record<string, unknown>>,
  workerId = "daemon",
): Promise<Result<void, AdapterError>> {
  return withDaemonLease(durability, DAEMON_EVENTS_STREAM, workerId, async (fence) => {
    const wrote = await durability.journal.append(fence, { type, at: atIso, data });
    return wrote.ok ? ok(undefined) : err({ kind: "failed", message: wrote.error.message });
  });
}

function tsEpochFor(d: Readonly<Record<string, unknown>>, parsedMs: number) {
  if (typeof d.ts_epoch === "number") return d.ts_epoch;
  if (Number.isFinite(parsedMs)) return Math.floor(parsedMs / 1000);
  return undefined;
}

/** Converts a `RunJournal` entry into a `DaemonEvent` for DORA metrics and patrol checks. */
export function journalEntryToEvent(entry: JournalEntry): DaemonEvent {
  const d = entry.data;
  const parsedMs = Date.parse(entry.at);
  const tsEpoch = tsEpochFor(d, parsedMs);
  return {
    type: entry.type,
    ts: entry.at,
    ...(tsEpoch !== undefined ? { tsEpoch } : {}),
    ...(typeof d.result === "string" ? { result: d.result } : {}),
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
  return ok(res.value.map(journalEntryToEvent));
}
