import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { usageLimitLine } from "../../../shared/kernel/usage-limit-line";
import { decide } from "../domain/pipeline-machine";
import { renderPipelineStateMarkdown } from "../domain/pipeline-render";
import type {
  PipelineEffect,
  PipelineStartOptions,
  PipelineState,
  PipelineTemplate,
  StageId,
} from "../domain/pipeline-types";
import { describeRunOutcome } from "../domain/run-outcome";
import { addUsage, type StageFailure } from "../domain/stage-usage";
import type { PipelinePorts } from "../pipeline-ports";
import { withFallbackModel } from "./fallback-model";
import { withMeteredAgent, withMeteredReviewer } from "./metered-agent";
import { stoppedRun } from "./person-answers";
import { hearPerson } from "./person-notes";
import { runPostCompletionCleanup } from "./pipeline-cleanup";
import {
  acquirePipelineLease,
  PIPELINE_LEASE_MS,
  withLeaseKeepAlive,
  withPulse,
} from "./pipeline-lease";
import { noteGateFailure, noteGatePassed, noteRunFinished } from "./pipeline-lessons";
import { tellEnd, tellStart } from "./pipeline-notify";
import { recordResumeFacts } from "./pipeline-resume";
import { explainSpentBudget, withinRunBudget } from "./pipeline-run-budget";
import { emitDoraCompletionEvent, recordRouteResult } from "./pipeline-run-outcome";
import { buildInitialState } from "./pipeline-stage-intake";
import { recordRunCostEvents } from "./pipeline-stage-postmerge";
import { executePipelineStage } from "./pipeline-stages-delivery";
import { atItsPace, startFacts } from "./stage-pace";

export { buildInitialState };

export interface PipelineRunResult {
  readonly exitCode: number;
  readonly runId?: string;
  readonly status?: string;
}

/** `classifyFailure` knows this line, so the daemon does not start the run again. */
const ACCOUNT_REFUSED =
  "  ✗ The model refused this account, so a retry cannot help. Check its sign-in, its credit and its usage limit.";

interface OrchestratorEnv {
  readonly repoRoot: string;
  readonly opts: PipelineStartOptions;
  readonly fence: FenceToken;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
  readonly startedAt: string;
  readonly logs: string[];
}

/** Adds one line to the run's history. */
const note = (env: OrchestratorEnv, type: string, data: Readonly<Record<string, unknown>>) =>
  env.ports.durability.journal.append(env.fence, {
    type,
    at: new Date(env.ports.now()).toISOString(),
    data,
  });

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
  before: PipelineState,
  stage: StageId,
  signalName: string,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  const { state, went } = await followPerson(before, stage, env);
  if (went) return went;
  const sig = await env.ports.durability.signals.take(state.runId, signalName);
  if (sig.ok && sig.value) {
    env.emit(`  ✓ Durable approval received for stage ${stage}`);
    const next = decide(state, { type: "signal_approved", stage });
    return applyEffects(next.state, next.effects, env);
  }
  await explainSpentBudget(state, stage, env);
  env.emit(`  ⏸ Stage ${stage} waiting for approval signal: ${signalName}`);
  const pr = state.prUrl ? { pr_url: state.prUrl } : {};
  await note(env, "stage.gate_waiting", { stage, signal: signalName, ...pr });
  await persistState(state, env);
  return state;
}

async function recordStageFailure(
  state: PipelineState,
  stage: StageId,
  error: StageFailure,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  // Print why: the job log and the failure comment show only stdout, and without this line a
  // failed stage left no reason anywhere a person could read it (#9060's first CI run).
  // The tail: a long build log ends with the reason it stopped.
  const msg = error.message;
  const shown = msg.length > 4000 ? `…${msg.slice(-4000)}` : msg;
  env.emit(`  ✗ Stage ${stage} failed: ${shown}`);
  if (error.agentFailure === "auth") env.emit(ACCOUNT_REFUSED);
  if (error.agentFailure === "usage_limit") env.emit(usageLimitLine(error.message, "  "));
  env.logs.push(`### ${stage}: failed (${error.message})`);
  await note(env, "stage.failed", {
    stage,
    error: error.message,
    costUsd: error.usage?.costUsd ?? 0,
  });
  const { usage = {}, agentFailure, nothingToRepair, learned } = error;
  const paid = { ...state, ...learned, ...addUsage(state, usage), agentFailure };
  await recordResumeFacts(paid, env.fence, env.ports);
  const next = decide(paid, {
    type: "stage_failed",
    stage,
    error: error.message,
    nothingToRepair,
  });
  const noted = await noteGateFailure(next.state, stage, error.message, env);
  return applyEffects(noted, next.effects, env);
}

async function recordStageResult(
  state: PipelineState,
  stage: StageId,
  res: Awaited<ReturnType<typeof executePipelineStage>>,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  if (!res.ok) return recordStageFailure(state, stage, res.error, env);
  const out = res.value;
  env.logs.push(`### ${stage}: complete`);
  await note(env, "stage.completed", { stage, costUsd: out.costUsd ?? 0 });
  await env.ports.progressMarker?.record("progressing", new Date(env.ports.now()).toISOString());
  const updates: Partial<PipelineState> = {
    ...(out.updates ?? {}),
    ...addUsage(state, out),
    agentFailure: undefined,
    openFailure: await noteGatePassed(
      out.updates?.openFailure ?? state.openFailure,
      state,
      stage,
      env,
    ),
  };
  await recordResumeFacts({ ...state, ...updates }, env.fence, env.ports);
  const next = decide(state, { type: "stage_succeeded", stage, updates });
  return applyEffects(next.state, next.effects, env);
}

/** Hears what a person sent since the last look, and follows it when it changes where the run goes. */
async function followPerson(before: PipelineState, stage: StageId, env: OrchestratorEnv) {
  const { state, turn } = await hearPerson(before, stage, env);
  const elsewhere = (await stoppedRun(state, env)) ?? turn;
  const next = elsewhere?.state ?? state;
  if (next !== before) await recordResumeFacts(next, env.fence, env.ports);
  if (!elsewhere) return { state };
  return { state, went: await applyEffects(elsewhere.state, elsewhere.effects, env) };
}

async function runStageEffect(
  before: PipelineState,
  stage: StageId,
  env: OrchestratorEnv,
): Promise<PipelineState> {
  const { state: entered, went } = await followPerson(before, stage, env);
  if (went) return went;
  const hb = await env.ports.durability.queue.heartbeat(env.fence, PIPELINE_LEASE_MS);
  if (!hb.ok) {
    env.emit(`✗ Lost pipeline lease before stage ${stage}: ${hb.error.message}`);
    const lost = decide(entered, { type: "stage_failed", stage, error: hb.error.message });
    return applyEffects(lost.state, lost.effects, env);
  }
  const state = await withinRunBudget(entered, stage, env);
  if (state === null) {
    const held = decide(entered, { type: "stage_needs_approval", stage });
    return applyEffects(held.state, held.effects, env);
  }
  env.emit(`▸ Stage: ${stage}`);
  await note(env, "stage.started", { stage });
  await persistState(state, env);
  // An approval that is already there counts before the merge rule runs its slow checks again.
  const early =
    stage === "merge"
      ? await env.ports.durability.signals.take(state.runId, "approve:merge")
      : null;
  const input = early?.ok && early.value ? { ...state, approvedStage: stage } : state;
  const { result: res, slow } = await atItsPace(stage, env, () =>
    withPulse(env.ports, state, stage, () =>
      withLeaseKeepAlive(env.ports, env.fence, () => executePipelineStage(stage, input, env)),
    ),
  );
  if (slow) await note(env, "prediction.anomaly", { ...slow });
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
    if (eff.type === "skip_stage") {
      env.emit(`  ○ Stage ${eff.stage} skipped (intelligence: ${eff.reason})`);
      await note(env, "stage.skipped", { stage: eff.stage, reason: eff.reason });
    } else if (eff.type === "self_heal") {
      env.emit(`  ▸ Self-healing cycle ${eff.cycle}/${state.maxSelfHeal}: returning to build`);
      await note(env, "pipeline.self_heal", { cycle: eff.cycle, error: eff.error });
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

async function finalizeRun(final: PipelineState, env: OrchestratorEnv): Promise<PipelineRunResult> {
  await recordRunCostEvents(final, env.opts.model || "opus", env.fence, env.ports);
  const succeeded = final.status === "complete" || final.status === "waiting_approval";
  await recordRouteResult(final, env.ports);
  await Promise.all([
    emitDoraCompletionEvent(final, env.opts, env.startedAt, env.ports, env.repoRoot),
    noteRunFinished(final, env),
  ]);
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
  env.emit(describeRunOutcome(final));
  await env.ports.durability.queue.complete(env.fence, succeeded ? "succeeded" : "failed");
  await tellEnd(env, final);
  return { exitCode: succeeded ? 0 : 1, runId: final.runId, status: final.status };
}

/** Acquires a fenced lease and interprets `decide()` effects until terminal or waiting on signal. */
export async function runOrchestrator(
  repoRoot: string,
  template: PipelineTemplate,
  opts: PipelineStartOptions,
  initial: PipelineState,
  unmetered: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const metered = withMeteredAgent(
    withFallbackModel(unmetered, opts.fallbackModel),
    initial.issueNumber,
  );
  const ports = withMeteredReviewer(metered, initial);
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
    await note(env, "pipeline.started", await startFacts(template.name, initial, env));
    await tellStart(env, initial);
    const first = decide(initial, { type: "start" });
    const final = await applyEffects(first.state, first.effects, env);
    return ok(await finalizeRun(final, env));
  } catch (cause) {
    await ports.durability.queue.complete(env.fence, "failed");
    return err({ kind: "failed", message: String(cause) });
  } finally {
    await ports.pulse?.end(initial.runId).catch(() => undefined);
  }
}
