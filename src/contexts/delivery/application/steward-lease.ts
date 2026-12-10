import type { DurabilityError, FenceToken, WorkQueue } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, type Result } from "../../../shared/kernel/result";

const STEWARD_LEASE_MS = 60_000;

function durabilityFailure(error: DurabilityError): AdapterError {
  if (error.kind === "transient" || error.kind === "not_found") {
    return { kind: error.kind, message: error.message };
  }
  return { kind: "failed", message: `${error.kind}: ${error.message}` };
}

/**
 * Runs a fenced steward write: uses the caller's explicit `FenceToken` as-is (so a stale caller
 * fence fails closed), or acquires and completes a scoped per-PR lease on `WorkQueue` when invoked
 * standalone from the CLI.
 */
export async function withStewardFence<T>(
  queue: WorkQueue,
  pr: number,
  scope: string,
  explicit: FenceToken | undefined,
  fn: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  if (explicit) return fn(explicit);
  const pool = `steward:pr-${pr}`;
  const enq = await queue.enqueue({
    pool,
    runId: pool,
    dedupeKey: `${pool}:${scope}`,
    payload: { pr, scope },
  });
  if (!enq.ok && enq.error.kind !== "duplicate") return err(durabilityFailure(enq.error));
  const claimed = await queue.claim(pool, `steward:${scope}`, STEWARD_LEASE_MS);
  if (!claimed.ok) return err(durabilityFailure(claimed.error));
  if (!claimed.value) {
    return err({
      kind: "transient",
      message: `stale_fence: PR #${pr} steward lease is held by another worker`,
    });
  }
  const { fence } = claimed.value;
  let outcome: "succeeded" | "failed" = "failed";
  try {
    const result = await fn(fence);
    outcome = result.ok ? "succeeded" : "failed";
    return result;
  } finally {
    await queue.complete(fence, outcome);
  }
}
