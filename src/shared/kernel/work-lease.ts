/** The lease on one piece of work that a single process may do at a time. */
import type { DurabilityError, FenceToken, WorkQueue } from "./durability";
import type { AdapterError } from "./ports";
import { err, ok, type Result } from "./result";

type Queue = Pick<WorkQueue, "enqueue" | "claim" | "complete">;
type Fenced<T> = Promise<Result<T, AdapterError>>;

export const durabilityFailure = ({ kind, message }: DurabilityError): AdapterError =>
  kind === "transient" || kind === "not_found"
    ? { kind, message }
    : { kind: "failed", message: `${kind}: ${message}` };

export interface WorkLeaseRequest {
  readonly pool: string;
  /** The run that does the work; the pool's name when the work belongs to no run. */
  readonly runId?: string;
  readonly dedupeKey: string;
  readonly workerId: string;
  readonly leaseMs: number;
  readonly payload?: Readonly<Record<string, unknown>>;
  /** What to say when another worker holds the lease. */
  readonly held: string;
}

/** Tries once. A lease that another worker holds is a `transient` failure. */
export async function claimWork(
  queue: Pick<Queue, "enqueue" | "claim">,
  { pool, runId = pool, dedupeKey, workerId, leaseMs, payload = {}, held }: WorkLeaseRequest,
): Fenced<FenceToken> {
  const queued = await queue.enqueue({ pool, runId, dedupeKey, payload });
  if (!queued.ok && queued.error.kind !== "duplicate") return err(durabilityFailure(queued.error));
  const claimed = await queue.claim(pool, workerId, leaseMs);
  if (!claimed.ok) return err(durabilityFailure(claimed.error));
  return claimed.value ? ok(claimed.value.fence) : err({ kind: "transient", message: held });
}

/** Does the work, and gives the lease back whatever happens. */
export async function finishWork<T>(
  queue: Pick<Queue, "complete">,
  fence: FenceToken,
  work: (fence: FenceToken) => Fenced<T>,
): Fenced<T> {
  let outcome: "succeeded" | "failed" = "failed";
  try {
    const result = await work(fence);
    if (result.ok) outcome = "succeeded";
    return result;
  } finally {
    await queue.complete(fence, outcome);
  }
}

/** Claims the lease, does the work, and gives the lease back. */
export async function withWorkLease<T>(
  queue: Queue,
  request: WorkLeaseRequest,
  work: (fence: FenceToken) => Fenced<T>,
): Fenced<T> {
  const claimed = await claimWork(queue, request);
  return claimed.ok ? finishWork(queue, claimed.value, work) : claimed;
}
