import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { decide } from "../domain/pipeline-machine";
import { renderPipelineStateMarkdown } from "../domain/pipeline-render";
import type {
  PipelineEffect,
  PipelineStartOptions,
  PipelineState,
  PipelineTemplate,
  StageId,
} from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import { recordPostRunLesson, runPostCompletionCleanup } from "./pipeline-cleanup";
import { PIPELINE_LEASE_MS, withLeaseKeepAlive } from "./pipeline-lease";
import { recordResumeFacts } from "./pipeline-resume";
import { buildInitialState } from "./pipeline-stage-intake";
import { recordRunCostEvents } from "./pipeline-stage-postmerge";
import { executePipelineStage } from "./pipeline-stages-delivery";

export { buildInitialState };

export interface PipelineRunResult {
  readonly exitCode: number;
  readonly runId?: string;
  readonly status?: string;
}

interface OrchestratorEnv {
  readonly repoRoot: string;
  readonly opts: PipelineStartOptions;
  readonly fence: FenceToken;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
  readonly startedAt: string;
  readonly logs: string[];
}

async function acquirePipelineLease(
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

async function persistState(state: PipelineState, env: OrchestratorEnv): Promise<void> {
  const md = renderPipelineStateMarkdown(
    state,
    env.startedAt,
    new Date(env.ports.now()).toISOString(),
    env.logs,
  );
  await env.ports.artifacts.write(`${env.repoRoot}/.claude/pipeline-state.md`, md);
}

async function handleApprovalEffect(
  state: PipelineState,
  stage: StageId,
  signalName: string,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  const sig = await env.ports.durability.signals.take(state.runId, signalName);
  if (sig.ok && sig.value) {
    env.emit(`  ✓ Durable approval received for stage ${stage}`);
    const next = decide(state, { type: "signal_approved", stage });
    return applyEffects(next.state, next.effects, env);
  }
  env.emit(`  ⏸ Stage ${stage} waiting for approval signal: ${signalName}`);
  await env.ports.durability.journal.append(env.fence, {
    type: "stage.gate_waiting",
    at: new Date(env.ports.now()).toISOString(),
    data: { stage, signal: signalName },
  });
  await persistState(state, env);
  return state;
}

async function recordStageResult(
  state: PipelineState,
  stage: StageId,
  res: Awaited<ReturnType<typeof executePipelineStage>>,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  const nowIso = new Date(env.ports.now()).toISOString();
  if (!res.ok) {
    // Print why: the job log and the failure comment show only stdout, and without this line a
    // failed stage left no reason anywhere a person could read it (#9060's first CI run).
    // The tail: a long build log ends with the reason it stopped.
    const msg = res.error.message;
    env.emit(`  ✗ Stage ${stage} failed: ${msg.length > 4000 ? `…${msg.slice(-4000)}` : msg}`);
    env.logs.push(`### ${stage}: failed (${res.error.message})`);
    await env.ports.durability.journal.append(env.fence, {
      type: "stage.failed",
      at: nowIso,
      data: { stage, error: res.error.message },
    });
    const next = decide(state, { type: "stage_failed", stage, error: res.error.message });
    return applyEffects(next.state, next.effects, env);
  }
  const out = res.value;
  env.logs.push(`### ${stage}: complete`);
  await env.ports.durability.journal.append(env.fence, {
    type: "stage.completed",
    at: nowIso,
    data: { stage, costUsd: out.costUsd ?? 0 },
  });
  await env.ports.progressMarker?.record("progressing", nowIso);
  const updates: Partial<PipelineState> = {
    ...(out.updates ?? {}),
    inputTokens: state.inputTokens + (out.inputTokens ?? 0),
    outputTokens: state.outputTokens + (out.outputTokens ?? 0),
    costUsd: state.costUsd + (out.costUsd ?? 0),
  };
  await recordResumeFacts({ ...state, ...updates }, env.fence, env.ports);
  const next = decide(state, { type: "stage_succeeded", stage, updates });
  return applyEffects(next.state, next.effects, env);
}

async function runStageEffect(
  state: PipelineState,
  stage: StageId,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  const cancel = await env.ports.durability.signals.take(state.runId, "cancel");
  if (cancel.ok && cancel.value) {
    const aborted = decide(state, { type: "signal_cancelled", reason: "cancel signal" });
    return applyEffects(aborted.state, aborted.effects, env);
  }
  await env.ports.durability.queue.heartbeat(env.fence, PIPELINE_LEASE_MS);
  env.emit(`▸ Stage: ${stage}`);
  await persistState(state, env);
  // An approval that is already there counts before the merge rule runs its slow checks again.
  const early =
    stage === "merge"
      ? await env.ports.durability.signals.take(state.runId, "approve:merge")
      : null;
  const input = early?.ok && early.value ? { ...state, approvedStage: stage } : state;
  const res = await withLeaseKeepAlive(env.ports, env.fence, () =>
    executePipelineStage(stage, input, {
      repoRoot: env.repoRoot,
      opts: env.opts,
      fence: env.fence,
      ports: env.ports,
      emit: env.emit,
    }),
  );
  if (res.ok && res.value.needsApproval) {
    const held = decide(state, { type: "stage_needs_approval", stage });
    return applyEffects(held.state, held.effects, env);
  }
  return recordStageResult(state, stage, res, env);
}

async function applyEffects(
  state: PipelineState,
  effects: readonly PipelineEffect[],
  env: OrchestratorEnv,
): Promise<PipelineState> {
  for (const eff of effects) {
    const nowIso = new Date(env.ports.now()).toISOString();
    if (eff.type === "skip_stage") {
      env.emit(`  ○ Stage ${eff.stage} skipped (intelligence: ${eff.reason})`);
      await env.ports.durability.journal.append(env.fence, {
        type: "stage.skipped",
        at: nowIso,
        data: { stage: eff.stage, reason: eff.reason },
      });
    } else if (eff.type === "self_heal") {
      env.emit(`  ▸ Self-healing cycle ${eff.cycle}/${state.maxSelfHeal}: returning to build`);
      await env.ports.durability.journal.append(env.fence, {
        type: "pipeline.self_heal",
        at: nowIso,
        data: { cycle: eff.cycle, error: eff.error },
      });
    } else if (eff.type === "await_signal") {
      return handleApprovalEffect(state, eff.stage, eff.signalName, env);
    } else if (eff.type === "finish") {
      await persistState(state, env);
      return state;
    } else if (eff.type === "run_stage") {
      return runStageEffect(state, eff.stage, env);
    }
  }
  return state;
}

const DORA_EVENTS_STREAM = "daemon:events";

async function emitDoraCompletionEvent(final: PipelineState, env: OrchestratorEnv): Promise<void> {
  if (final.status === "waiting_approval") return;
  const nowMs = env.ports.now();
  const startedMs = Date.parse(env.startedAt);
  const durationSec = Number.isFinite(startedMs)
    ? Math.max(0, Math.round((nowMs - startedMs) / 1000))
    : 0;
  const atIso = new Date(nowMs).toISOString();
  const enq = await env.ports.durability.queue.enqueue({
    pool: DORA_EVENTS_STREAM,
    runId: DORA_EVENTS_STREAM,
    dedupeKey: `pipeline.completed:${final.runId}:${nowMs}`,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate") return;
  const claimed = await env.ports.durability.queue.claim(DORA_EVENTS_STREAM, final.runId, 10_000);
  if (!claimed.ok || !claimed.value) return;
  try {
    await env.ports.durability.journal.append(claimed.value.fence, {
      type: "pipeline.completed",
      at: atIso,
      data: {
        ts_epoch: Math.floor(nowMs / 1000),
        run_id: final.runId,
        result: final.status === "complete" ? "success" : "failure",
        duration_s: durationSec,
        issue: final.issueNumber ? Number(final.issueNumber) || final.issueNumber : undefined,
        pr_url: final.prUrl || undefined,
        topology: final.teamTopology || undefined,
        self_heal_cycles: final.selfHealCount,
        cost_usd: final.costUsd,
      },
    });
  } finally {
    await env.ports.durability.queue.complete(claimed.value.fence, "succeeded");
  }
}

async function finalizeRun(final: PipelineState, env: OrchestratorEnv): Promise<PipelineRunResult> {
  await recordRunCostEvents(final, env.opts.model || "opus", env.fence, env.ports);
  const succeeded = final.status === "complete" || final.status === "waiting_approval";
  if (final.routeDecisionId && env.ports.intelligence?.recordRouteOutcome) {
    const outcome = final.status === "complete" ? "success" : "failure";
    await env.ports.intelligence.recordRouteOutcome(final.routeDecisionId, outcome, final.costUsd);
  }
  await Promise.all([emitDoraCompletionEvent(final, env), recordPostRunLesson(final, env.ports)]);
  if (final.status === "complete") {
    await runPostCompletionCleanup(
      env.repoRoot,
      final,
      env.startedAt,
      env.logs,
      env.fence,
      env.ports,
    );
    env.emit("✓ Pipeline complete");
  }
  await env.ports.durability.queue.complete(env.fence, succeeded ? "succeeded" : "failed");
  return { exitCode: succeeded ? 0 : 1, runId: final.runId, status: final.status };
}

/** Acquires a fenced lease and interprets `decide()` effects until terminal or waiting on signal. */
export async function runOrchestrator(
  repoRoot: string,
  template: PipelineTemplate,
  opts: PipelineStartOptions,
  initial: PipelineState,
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const fenceRes = await acquirePipelineLease(ports, initial.runId);
  if (!fenceRes.ok) return fenceRes;
  const startedAt = new Date(ports.now()).toISOString();
  const env: OrchestratorEnv = {
    repoRoot,
    opts,
    fence: fenceRes.value,
    ports,
    emit,
    startedAt,
    logs: [],
  };
  try {
    await ports.durability.journal.append(env.fence, {
      type: "pipeline.started",
      at: startedAt,
      data: { template: template.name, goal: initial.goal, issue: initial.issueNumber },
    });
    const first = decide(initial, { type: "start" });
    const final = await applyEffects(first.state, first.effects, env);
    return ok(await finalizeRun(final, env));
  } catch (cause) {
    await ports.durability.queue.complete(env.fence, "failed");
    return err({ kind: "failed", message: String(cause) });
  }
}
