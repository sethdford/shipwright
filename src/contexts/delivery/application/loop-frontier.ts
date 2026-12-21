import type { FenceToken } from "../../../shared/kernel/durability";
import { computeBatsAllocation, renderBatsBudgetBlock } from "../domain/bats-budget";
import { renderExplorerPacket } from "../domain/explorer-packet";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState, StucknessSample } from "../domain/loop-convergence";
import { buildZeroDiffDiagnostic } from "../domain/probe-critic";
import type { IterationSnapshot } from "../domain/progress";
import type { DailyBudgetStatus, LoopPorts } from "../loop-ports";
import { runLoopExplorer } from "./explorer";
import type { IterationResult, LoopIterationInput } from "./loop-iteration";
import { runProbeAndResumeCheck } from "./probe-resume";

const MAX_PROBE_ROUNDS = 2;

export interface LoopFrontierState {
  readonly opts: LoopOptions;
  readonly repoRoot: string;
  readonly fence: FenceToken;
  readonly ports: LoopPorts;
  readonly emit: (line: string) => void;
  readonly dod: string;
  readonly startedAtMs: number;
  readonly recentLogs: string[];
  readonly samples: StucknessSample[];
  readonly progressHistory: IterationSnapshot[];
  readonly logEntries: string[];
  testFeedback: string;
  stucknessHint: string;
  explorerPacket: string;
  builderSessionId: string;
  probeRounds: number;
  probeResumePending: boolean;
}

/** Runs Cheap AST Explorer once at loop start (Layer-1 AST always; Layer-2 haiku when auditAgent is on). */
export async function initializeLoopExplorer(
  initial: LoopRunState,
  ctx: LoopFrontierState,
): Promise<LoopRunState> {
  if (!ctx.ports.explorer) return initial;
  const packet = await runLoopExplorer(
    ctx.repoRoot,
    initial.goal,
    initial.loopStartCommit,
    ctx.fence,
    ctx.ports,
    ctx.opts.auditAgent,
  );
  ctx.explorerPacket = renderExplorerPacket(packet);
  if (packet.candidateFiles.length > 0 || packet.explorerNotes) {
    ctx.emit(
      `  Explorer (${packet.source}): ${packet.candidateFiles.length} files, ${packet.relatedTests.length} tests`,
    );
  }
  return packet.explorerCostUsd > 0
    ? { ...initial, costUsd: initial.costUsd + packet.explorerCostUsd }
    : initial;
}

/** Builds per-iteration inputs with live BATS allocation, ExplorerPacket, and session resume ID. */
export function buildIterationInput(
  state: LoopRunState,
  budgetStatus: DailyBudgetStatus | null,
  ctx: LoopFrontierState,
): LoopIterationInput {
  const snap = {
    iteration: state.iteration,
    maxIterations: state.maxIterations,
    spentUsd: budgetStatus?.spentUsd ?? state.costUsd,
    budgetLimitUsd: budgetStatus?.limitUsd ?? null,
    elapsedMs: Math.max(0, ctx.ports.now() - ctx.startedAtMs),
    maxWallClockMs: null,
    defaultMaxTurns: ctx.opts.maxTurns,
    preferredEffort: ctx.opts.effort,
  };
  const alloc = computeBatsAllocation(snap);
  const shouldResume =
    Boolean(ctx.builderSessionId) && (ctx.opts.sessionContinuity || ctx.probeResumePending);
  return {
    testFeedback: ctx.testFeedback,
    stucknessHint: ctx.stucknessHint,
    dod: ctx.dod,
    batsBlock: renderBatsBudgetBlock(snap, alloc),
    ...(state.iteration === 0 && ctx.explorerPacket ? { explorerPacket: ctx.explorerPacket } : {}),
    ...(shouldResume ? { resumeSessionId: ctx.builderSessionId } : {}),
    maxTurns: alloc.maxTurns,
    maxBudgetUsd: alloc.maxBudgetUsd,
    effort: alloc.effort,
  };
}

/** Records test feedback, stuckness sample, builder session ID, and zero-diff diagnostic nudge. */
export function recordIterationSignals(
  state: LoopRunState,
  iter: IterationResult,
  insertions: number,
  diffHash: string,
  gate: { readonly passed: boolean; readonly output: string },
  ctx: LoopFrontierState,
): void {
  ctx.testFeedback = gate.passed ? "" : gate.output;
  if (iter.sessionId) ctx.builderSessionId = iter.sessionId;
  ctx.probeResumePending = false;
  if (insertions === 0 && !iter.completedSignal && gate.passed) {
    ctx.stucknessHint = buildZeroDiffDiagnostic(state.iteration, iter.exitCode, iter.outputText);
  }
  ctx.samples.push({
    diffHash,
    errorHash: gate.passed ? "none" : gate.output.slice(0, 120),
    exitCode: gate.passed ? iter.exitCode : 1,
  });
  ctx.logEntries.push(`### Iteration ${state.iteration}: tests=${gate.passed ? "pass" : "fail"}`);
}

/** Runs Probe-and-Resume Execution Critic before accepting `LOOP_COMPLETE` when `--audit-agent` is enabled. */
export async function verifyCandidateWithProbeCritic(
  state: LoopRunState,
  ctx: LoopFrontierState,
): Promise<{ readonly accepted: boolean; readonly state: LoopRunState }> {
  if (!ctx.opts.auditAgent || !ctx.ports.probeFork) return { accepted: true, state };
  ctx.probeRounds += 1;
  const check = await runProbeAndResumeCheck({
    opts: ctx.opts,
    goal: state.goal,
    repoRoot: ctx.repoRoot,
    baseRef: state.loopStartCommit,
    round: ctx.probeRounds,
    maxRounds: MAX_PROBE_ROUNDS,
    fence: ctx.fence,
    ports: ctx.ports,
  });
  const nextState: LoopRunState = {
    ...state,
    inputTokens: state.inputTokens + check.usage.inputTokens,
    outputTokens: state.outputTokens + check.usage.outputTokens,
    costUsd: state.costUsd + check.usage.costUsd,
  };
  if (check.decision.action === "accept") {
    ctx.emit(`  ✓ Probe critic approved (round ${ctx.probeRounds}/${MAX_PROBE_ROUNDS})`);
    return { accepted: true, state: nextState };
  }
  ctx.testFeedback = check.decision.feedback;
  ctx.probeResumePending = true;
  if (check.decision.action === "resume_builder") {
    ctx.emit(
      `  ⚠ Probe critic rejected (round ${ctx.probeRounds}/${MAX_PROBE_ROUNDS}) — resuming builder: ${check.verdict.summary}`,
    );
    return { accepted: false, state: nextState };
  }
  ctx.emit(`✗ Circuit breaker tripped (probe critic rejected after ${ctx.probeRounds} rounds).`);
  return { accepted: false, state: { ...nextState, status: "circuit_breaker" } };
}

/** Checks durable cancel/pause signals for a loop run. */
export async function checkLoopSignals(
  ports: LoopPorts,
  runId: string,
): Promise<"cancel" | "pause" | null> {
  const cancel = await ports.durability.signals.take(runId, "cancel");
  if (cancel.ok && cancel.value) return "cancel";
  const pause = await ports.durability.signals.take(runId, "pause");
  return pause.ok && pause.value ? "pause" : null;
}

/** Creates initial frontier state for a durable loop run. */
export function createLoopFrontierState(
  opts: LoopOptions,
  repoRoot: string,
  fence: FenceToken,
  ports: LoopPorts,
  emit: (line: string) => void,
  dod: string,
): LoopFrontierState {
  return {
    opts,
    repoRoot,
    fence,
    ports,
    emit,
    dod,
    startedAtMs: ports.now(),
    recentLogs: [],
    samples: [],
    progressHistory: [],
    logEntries: [],
    testFeedback: "",
    stucknessHint: "",
    explorerPacket: "",
    builderSessionId: "",
    probeRounds: 0,
    probeResumePending: false,
  };
}
