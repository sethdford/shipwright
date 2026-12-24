import type { Durability, DurabilityError, Lease } from "./durability";
import { ok, type Result } from "./result";

const TRIES = 50;
const WAIT_MS = 50;

export interface StreamLeaseRequest {
  readonly stream: string;
  readonly workerId: string;
  readonly leaseMs: number;
  /** Tells this writer's work item from every other one. */
  readonly dedupeKey: string;
  /** Without it there is one try. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * The lease to write one entry to a stream that many processes write, on more than one machine when
 * they share the store. They take turns: whoever finds the stream held waits a moment instead of
 * losing its entry. Null when the stream is still held at the end.
 */
export async function claimStream(
  { queue }: Pick<Durability, "queue">,
  { stream, workerId, leaseMs, dedupeKey, sleep }: StreamLeaseRequest,
): Promise<Result<Lease | null, DurabilityError>> {
  const tries = sleep ? TRIES : 1;
  let last: Result<Lease | null, DurabilityError> = ok(null);
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep?.(WAIT_MS);
    const enqueued = await queue.enqueue({ pool: stream, runId: stream, dedupeKey, payload: {} });
    if (!enqueued.ok && enqueued.error.kind !== "duplicate") last = enqueued;
    else last = await queue.claim(stream, workerId, leaseMs);
    if (last.ok ? last.value !== null : last.error.kind !== "transient") return last;
  }
  return last;
}
