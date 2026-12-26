import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import { claimWork } from "../../../shared/kernel/work-lease";
import type { PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

/** The pipeline's lease on its work item; renewed while a stage runs. */
export const PIPELINE_LEASE_MS = 300_000;
const RENEW_EVERY_MS = 60_000;
const PULSE_EVERY_MS = 30_000;
const TICK_MS = 1_000;

/**
 * Runs `fn`, and `beat` again and again meanwhile. It waits in 1 s ticks so it stops within a second
 * of `fn` settling. A sleep that returns with no time passed (a test double) ends it, so it can
 * never spin on microtasks.
 */
async function whileBeating<T>(
  ports: Pick<PipelinePorts, "sleep" | "now">,
  everyMs: number,
  beat: () => Promise<unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const sleep = ports.sleep;
  if (!sleep) return fn();
  let done = false;
  const beating = (async () => {
    let waited = 0;
    while (!done) {
      const before = ports.now();
      await sleep(TICK_MS);
      if (ports.now() === before) return;
      waited += TICK_MS;
      if (!done && waited % everyMs === 0) {
        try {
          const keepGoing = await beat();
          if (keepGoing === false) return;
        } catch {
          // Heartbeat transport errors must not mask fn()'s result or cause unhandled rejections.
        }
      }
    }
  })();
  try {
    return await fn();
  } finally {
    done = true;
    await beating;
  }
}

/**
 * Runs `fn` while renewing the pipeline lease every minute. A stage can run far longer than the
 * lease (build took 5.5 min on #9060 run 5); the lease then expired, the heartbeat before the next
 * stage could not revive it, and the pr stage's first fenced write failed with stale_fence.
 */
export function withLeaseKeepAlive<T>(
  ports: Pick<PipelinePorts, "durability" | "sleep" | "now">,
  fence: FenceToken,
  fn: () => Promise<T>,
  onStaleFence?: () => void,
): Promise<T> {
  const renew = async () => {
    const res = await ports.durability.queue.heartbeat(fence, PIPELINE_LEASE_MS);
    if (!res.ok) {
      onStaleFence?.();
      return false;
    }
    return true;
  };
  return whileBeating(ports, RENEW_EVERY_MS, renew, fn);
}

/** Runs `fn`, and tells twice a minute that the run lives. A failure to tell is no fault of it. */
export async function withPulse<T>(
  ports: Pick<PipelinePorts, "sleep" | "now" | "pulse">,
  { runId, issueNumber }: Pick<PipelineState, "runId" | "issueNumber">,
  stage: string,
  fn: () => Promise<T>,
): Promise<T> {
  const { pulse } = ports;
  if (!pulse) return fn();
  const tell = () => pulse.beat({ runId, issue: issueNumber, stage }).catch(() => undefined);
  await tell();
  return whileBeating(ports, PULSE_EVERY_MS, tell, fn);
}

/** Claims the run's lease; its fence token guards every write the run makes. */
export function acquirePipelineLease(
  ports: PipelinePorts,
  runId: string,
): Promise<Result<FenceToken, AdapterError>> {
  const pool = `pipeline:${runId}`;
  return claimWork(ports.durability.queue, {
    pool,
    runId,
    dedupeKey: `${pool}:attempt:${ports.now()}`,
    workerId: `pipeline:${runId}`,
    leaseMs: PIPELINE_LEASE_MS,
    payload: { kind: "pipeline", runId },
    held: `pipeline lease held for ${runId}`,
  });
}
