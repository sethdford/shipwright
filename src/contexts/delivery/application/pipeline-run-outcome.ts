/** What a finished run reports to the stores that learn from runs: DORA events and the router log. */
import type { PipelineState } from "../domain/pipeline-types";
import { classifyRunOutcome } from "../domain/run-outcome";
import type { PipelinePorts } from "../pipeline-ports";

export const DORA_EVENTS_STREAM = "daemon:events";

function secondsSince(startedAt: string, nowMs: number): number {
  const startedMs = Date.parse(startedAt);
  return Number.isFinite(startedMs) ? Math.max(0, Math.round((nowMs - startedMs) / 1000)) : 0;
}

export async function emitDoraCompletionEvent(
  final: PipelineState,
  startedAt: string,
  ports: PipelinePorts,
): Promise<void> {
  if (final.status === "waiting_approval") return;
  const nowMs = ports.now();
  const enq = await ports.durability.queue.enqueue({
    pool: DORA_EVENTS_STREAM,
    runId: DORA_EVENTS_STREAM,
    dedupeKey: `pipeline.completed:${final.runId}:${nowMs}`,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate") return;
  const claimed = await ports.durability.queue.claim(DORA_EVENTS_STREAM, final.runId, 10_000);
  if (!claimed.ok || !claimed.value) return;
  const { fence } = claimed.value;
  try {
    await ports.durability.journal.append(fence, {
      type: "pipeline.completed",
      at: new Date(nowMs).toISOString(),
      data: {
        ts_epoch: Math.floor(nowMs / 1000),
        run_id: final.runId,
        result: final.status === "complete" ? "success" : "failure",
        outcome: classifyRunOutcome(final),
        failed_stage: final.status === "failed" ? final.currentStage || undefined : undefined,
        reason: final.status === "failed" ? final.lastError.slice(0, 300) || undefined : undefined,
        duration_s: secondsSince(startedAt, nowMs),
        issue: final.issueNumber ? Number(final.issueNumber) || final.issueNumber : undefined,
        pr_url: final.prUrl || undefined,
        topology: final.teamTopology || undefined,
        self_heal_cycles: final.selfHealCount,
        cost_usd: final.costUsd,
      },
    });
  } finally {
    await ports.durability.queue.complete(fence, "succeeded");
  }
}

/**
 * Tells the router how its decision turned out. A run that waits for a person has no outcome yet:
 * calling it a failure made the router move that kind of issue to a more expensive tier.
 */
export async function recordRouteResult(final: PipelineState, ports: PipelinePorts): Promise<void> {
  if (!final.routeDecisionId || final.status === "waiting_approval") return;
  const succeeded = final.status === "complete";
  await ports.intelligence?.recordRouteOutcome?.({
    decisionId: final.routeDecisionId,
    result: succeeded ? "success" : "failure",
    costUsd: (final.earlierCostUsd ?? 0) + final.costUsd,
    ...(!succeeded && final.agentFailure ? { agentFailure: final.agentFailure } : {}),
  });
}
