/** What a finished run reports to the stores that learn from runs: DORA events and the router log. */
import { claimStream } from "../../../shared/kernel/stream-lease";
import type { PipelineStartOptions, PipelineState } from "../domain/pipeline-types";
import { classifyRunOutcome } from "../domain/run-outcome";
import type { PipelinePorts } from "../pipeline-ports";
import { timelineOf } from "./pipeline-timeline";

export const DORA_EVENTS_STREAM = "daemon:events";

function secondsSince(startedAt: string, nowMs: number): number {
  const startedMs = Date.parse(startedAt);
  return Number.isFinite(startedMs) ? Math.max(0, Math.round((nowMs - startedMs) / 1000)) : 0;
}

/** The `pipeline.completed` event of a finished run, in the field names `events.jsonl` uses. */
export function completionEvent(
  final: PipelineState,
  startedAt: string,
  nowMs: number,
): Record<string, unknown> {
  const failed = final.status === "failed";
  return {
    ts_epoch: Math.floor(nowMs / 1000),
    run_id: final.runId,
    result: final.status === "complete" ? "success" : "failure",
    outcome: classifyRunOutcome(final),
    failed_stage: failed ? final.currentStage || undefined : undefined,
    reason: failed ? final.lastError.slice(0, 300) || undefined : undefined,
    duration_s: secondsSince(startedAt, nowMs),
    issue: final.issueNumber ? Number(final.issueNumber) || final.issueNumber : undefined,
    pr_url: final.prUrl || undefined,
    topology: final.teamTopology || undefined,
    self_heal_cycles: final.selfHealCount,
    cost_usd: final.costUsd,
    template: final.templateName,
    ...(final.trial ? { trial: { id: final.trial.id, arm: final.trial.arm } } : {}),
  };
}

/**
 * A run that waits for a person has no outcome, but it has cost something: without this event the
 * budget of a split issue (ADR-0064) could only guess.
 */
function waitingEvent(
  final: PipelineState,
  startedAt: string,
  nowMs: number,
): Record<string, unknown> {
  const { result: _result, outcome: _outcome, ...facts } = completionEvent(final, startedAt, nowMs);
  return { ...facts, stage: final.currentStage || undefined };
}

/**
 * Where a CI run leaves its `pipeline.completed` or `pipeline.waiting` event for the workflow to add to the shared event
 * log: the run's database is gone when the runner is, and the run retro reads that log.
 */
export const RUN_OUTCOME_ARTIFACT = ".claude/pipeline-artifacts/run-outcome.json";

/** The outcome as a file in the checkout, for the workflow that collects the runs on GitHub. */
async function writeOutcome(
  { final, data, at }: { final: PipelineState; data: Record<string, unknown>; at: string },
  ports: PipelinePorts,
  repoRoot: string,
): Promise<void> {
  const line = JSON.stringify({
    ts: at.replace(/\.\d{3}Z$/, "Z"),
    type: final.status === "waiting_approval" ? "pipeline.waiting" : "pipeline.completed",
    ...data,
    // Only here: in the journal the ledger's own rows already hold the tokens.
    input_tokens: final.inputTokens,
    output_tokens: final.outputTokens,
  });
  await ports.artifacts.write(`${repoRoot}/${RUN_OUTCOME_ARTIFACT}`, `${line}\n`);
}

export async function emitDoraCompletionEvent(
  final: PipelineState,
  opts: PipelineStartOptions,
  startedAt: string,
  ports: PipelinePorts,
  repoRoot?: string,
): Promise<void> {
  const waits = final.status === "waiting_approval";
  const nowMs = ports.now();
  const repo = await ports.intelligence?.repoName?.(repoRoot ?? ".");
  const facts = waits
    ? waitingEvent(final, startedAt, nowMs)
    : completionEvent(final, startedAt, nowMs);
  const timeline = await timelineOf(final, opts, ports);
  const data = { ...facts, timeline, ...(repo ? { repo } : {}) };
  const at = new Date(nowMs).toISOString();
  if (repoRoot) await writeOutcome({ final, data, at }, ports, repoRoot);
  if (waits) return;
  const claimed = await claimStream(ports.durability, {
    stream: DORA_EVENTS_STREAM,
    workerId: final.runId,
    leaseMs: 10_000,
    dedupeKey: `pipeline.completed:${final.runId}:${nowMs}`,
    ...(ports.sleep ? { sleep: ports.sleep } : {}),
  });
  if (!claimed.ok || !claimed.value) return;
  const { fence } = claimed.value;
  try {
    await ports.durability.journal.append(fence, { type: "pipeline.completed", at, data });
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
