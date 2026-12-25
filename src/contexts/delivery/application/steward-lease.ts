import type { FenceToken, WorkQueue } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import { withWorkLease } from "../../../shared/kernel/work-lease";

const STEWARD_LEASE_MS = 60_000;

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
  const request = {
    pool,
    dedupeKey: `${pool}:${scope}`,
    workerId: `steward:${scope}`,
    leaseMs: STEWARD_LEASE_MS,
    payload: { pr, scope },
    held: `stale_fence: PR #${pr} steward lease is held by another worker`,
  };
  return withWorkLease(queue, request, fn);
}
