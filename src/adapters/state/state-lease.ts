import { randomUUID } from "node:crypto";
import type { Durability, DurabilityError, FenceToken } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

const DEFAULT_LEASE_MS = 10_000;
/** Every writer of a stream takes its turn, also those on other machines when they share the store. */
const DEFAULT_MAX_ATTEMPTS = 200;
const DEFAULT_RETRY_DELAY_MS = 15;

export interface StateLeaseOptions {
  readonly leaseMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

export function toAdapterError(error: DurabilityError): AdapterError {
  if (error.kind === "transient" || error.kind === "not_found") {
    return { kind: error.kind, message: error.message };
  }
  return { kind: "failed", message: `${error.kind}: ${error.message}` };
}

/** One try: the lease, null when somebody else holds it, or why it did not work. */
async function tryLease(
  durability: Durability,
  streamId: string,
  workerId: string,
  leaseMs: number,
): Promise<Result<FenceToken | null, DurabilityError>> {
  const enq = await durability.queue.enqueue({
    pool: streamId,
    runId: streamId,
    dedupeKey: `${streamId}:${randomUUID()}`,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate") return enq;
  const claimed = await durability.queue.claim(streamId, workerId, leaseMs);
  return claimed.ok ? ok(claimed.value?.fence ?? null) : claimed;
}

async function acquireLease(
  durability: Durability,
  streamId: string,
  options: StateLeaseOptions,
): Promise<Result<FenceToken, AdapterError>> {
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const workerId = `state:${process.pid}:${randomUUID().slice(0, 8)}`;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const lease = await tryLease(durability, streamId, workerId, leaseMs);
    if (lease.ok && lease.value) return ok(lease.value);
    const isLast = attempt === maxAttempts;
    if (!lease.ok && (isLast || lease.error.kind !== "transient")) {
      return err(toAdapterError(lease.error));
    }
    if (!isLast) await Bun.sleep(retryDelayMs);
  }
  return err({ kind: "transient", message: `could not acquire durability lease for ${streamId}` });
}

/**
 * Runs `fn` under a short-lived `WorkQueue` lease for `streamId` and completes the lease afterward,
 * so concurrent CLI processes serialize writes and recover if a prior writer crashed mid-write.
 */
export async function withStateLease<T>(
  durability: Durability,
  streamId: string,
  fn: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
  options: StateLeaseOptions = {},
): Promise<Result<T, AdapterError>> {
  const lease = await acquireLease(durability, streamId, options);
  if (!lease.ok) return lease;
  let outcome: "succeeded" | "failed" = "failed";
  try {
    const result = await fn(lease.value);
    outcome = result.ok ? "succeeded" : "failed";
    return result;
  } finally {
    await durability.queue.complete(lease.value, outcome);
  }
}

export function appendStateEntry(
  durability: Durability,
  streamId: string,
  type: string,
  at: string,
  data: Readonly<Record<string, unknown>>,
): Promise<Result<void, AdapterError>> {
  return withStateLease(durability, streamId, async (fence) => {
    const wrote = await durability.journal.append(fence, { type, at, data });
    return wrote.ok ? ok(undefined) : err(toAdapterError(wrote.error));
  });
}
