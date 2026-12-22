import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelinePorts } from "../pipeline-ports";

/** The pipeline's lease on its work item; renewed while a stage runs. */
export const PIPELINE_LEASE_MS = 300_000;
const BEAT_EVERY_MS = 60_000;
const TICK_MS = 1_000;

/**
 * Runs `fn` while renewing the pipeline lease every minute. A stage can run far longer than the
 * lease (build took 5.5 min on #9060 run 5); the lease then expired, the heartbeat before the next
 * stage could not revive it, and the pr stage's first fenced write failed with stale_fence.
 * The keep-alive waits in 1 s ticks so it stops within a second of `fn` settling. A sleep that
 * returns with no time passed (a test double) ends it, so it can never spin on microtasks.
 */
export async function withLeaseKeepAlive<T>(
  ports: Pick<PipelinePorts, "durability" | "sleep" | "now">,
  fence: FenceToken,
  fn: () => Promise<T>,
): Promise<T> {
  const sleep = ports.sleep;
  if (!sleep) return fn();
  let done = false;
  const beat = (async () => {
    let waited = 0;
    while (!done) {
      const before = ports.now();
      await sleep(TICK_MS);
      if (ports.now() === before) return;
      waited += TICK_MS;
      if (done || waited < BEAT_EVERY_MS) continue;
      waited = 0;
      await ports.durability.queue.heartbeat(fence, PIPELINE_LEASE_MS);
    }
  })();
  try {
    return await fn();
  } finally {
    done = true;
    await beat;
  }
}

/** Claims the run's lease; its fence token guards every write the run makes. */
export async function acquirePipelineLease(
  ports: PipelinePorts,
  runId: string,
): Promise<Result<FenceToken, AdapterError>> {
  const pool = `pipeline:${runId}`;
  const enq = await ports.durability.queue.enqueue({
    pool,
    runId,
    dedupeKey: `${pool}:attempt:${ports.now()}`,
    payload: { kind: "pipeline", runId },
  });
  if (!enq.ok && enq.error.kind !== "duplicate") {
    return err({ kind: "failed", message: enq.error.message });
  }
  const claimed = await ports.durability.queue.claim(pool, `pipeline:${runId}`, PIPELINE_LEASE_MS);
  if (!claimed.ok) return err({ kind: "failed", message: claimed.error.message });
  if (!claimed.value)
    return err({ kind: "transient", message: `pipeline lease held for ${runId}` });
  return ok(claimed.value.fence);
}
