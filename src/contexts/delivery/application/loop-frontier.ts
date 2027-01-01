import type { FenceToken } from "../../../shared/kernel/durability";
import { computeBatsAllocation, renderBatsBudgetBlock } from "../domain/bats-budget";
import {
  emptyFoldedMemory,
  type FoldedWorkingMemory,
  foldIterationMemory,
  recordCriticConstraints,
  renderFoldedMemory,
} from "../domain/context-folding";
import { renderExplorerPacket } from "../domain/explorer-packet";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState, StucknessSample } from "../domain/loop-convergence";
import {
  anchorsFromHashes,
  emptyMemTrace,
  type MemTraceGraph,
  reconcileMemTrace,
  recordMemoryTrace,
  renderMemTraceSection,
} from "../domain/mem-trace";
import { buildZeroDiffDiagnostic, criticDetails } from "../domain/probe-critic";
import type { IterationSnapshot } from "../domain/progress";
import type { OpenLoopFailure } from "../lesson-ports";
import type { DailyBudgetStatus, LoopPorts } from "../loop-ports";
import { runLoopExplorer } from "./explorer";
import type { IterationResult, LoopIterationInput } from "./loop-iteration";
import { errorOf } from "./loop-progress";
import { noteTestFeedback, type TestGateOutcome } from "./loop-test-gate";
import { type ProbeCheckOutcome, runProbeAndResumeCheck } from "./probe-resume";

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
  foldedMemory: FoldedWorkingMemory;
  memTrace: MemTraceGraph;
  testFeedback: string;
  /** How much of that output was cut. */
  cutChars?: number;
  stucknessHint: string;
  /** What the quality gate said last, and how often in a row. */
  gateRefusal: { readonly why: string; readonly count: number };
  /** How often the repository's quick checks sent a finished build back. */
  checkRounds?: number;
  explorerPacket: string;
  builderSessionId: string;
  probeRounds: number;
  probeResumePending: boolean;
  openFailure?: OpenLoopFailure;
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

function combineWorkingMemory(ctx: LoopFrontierState): string {
  const parts = [renderFoldedMemory(ctx.foldedMemory), renderMemTraceSection(ctx.memTrace)].filter(
    (s) => s.trim().length > 0,
  );
  return parts.join("\n\n");
}

/** Builds per-iteration inputs with live BATS allocation, ExplorerPacket, folded memory + MemTrace, and session resume ID. */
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
  const folded = combineWorkingMemory(ctx);
  const shouldResume =
    Boolean(ctx.builderSessionId) && (ctx.opts.sessionContinuity || ctx.probeResumePending);
  return {
    testFeedback: ctx.testFeedback,
    cutChars: ctx.cutChars,
    stucknessHint: ctx.stucknessHint,
    dod: ctx.dod,
    batsBlock: renderBatsBudgetBlock(snap, alloc),
    ...(folded ? { foldedMemory: folded } : {}),
    ...(state.iteration === 0 && ctx.explorerPacket ? { explorerPacket: ctx.explorerPacket } : {}),
    ...(shouldResume ? { resumeSessionId: ctx.builderSessionId } : {}),
    maxTurns: alloc.maxTurns,
    maxBudgetUsd: alloc.maxBudgetUsd,
    effort: alloc.effort,
  };
}

/** Fetches insertions, diffHash, and live changed file hashes for the current iteration. */
export async function readIterationGitSnapshot(
  base: string | undefined,
  ctx: LoopFrontierState,
): Promise<{
  readonly insertions: number;
  readonly diffHash: string;
  readonly fileHashes: Readonly<Record<string, string>>;
}> {
  const { git } = ctx.ports;
  const [insertions, diffHash, fileHashes] = await Promise.all([
    git.diffStatInsertions(ctx.repoRoot, base),
    git.diffHash(ctx.repoRoot, base),
    git.changedFileHashes?.(ctx.repoRoot, base) ?? Promise.resolve({}),
  ]);
  return { insertions, diffHash, fileHashes };
}

/** Records test feedback, folded trajectory memory, MemTrace provenance graph, stuckness sample, and zero-diff diagnostic. */
export function recordIterationSignals(
  state: LoopRunState,
  iter: IterationResult,
  insertions: number,
  diffHash: string,
  gate: TestGateOutcome,
  ctx: LoopFrontierState,
  liveFileHashes: Readonly<Record<string, string>> = {},
): void {
  noteTestFeedback(gate, ctx);
  if (iter.sessionId) ctx.builderSessionId = iter.sessionId;
  ctx.probeResumePending = false;
  ctx.foldedMemory = foldIterationMemory(ctx.foldedMemory, {
    iteration: state.iteration,
    insertions,
    testsPassed: gate.passed,
    testOutput: gate.output,
    agentSummary: iter.outputText,
    secretLeaks: iter.secretLeaks,
  });
  ctx.memTrace = reconcileMemTrace(ctx.memTrace, liveFileHashes, state.iteration);
  ctx.memTrace = recordMemoryTrace(ctx.memTrace, {
    iteration: state.iteration,
    kind: gate.passed ? "observation" : "test_signal",
    anchors: anchorsFromHashes(liveFileHashes),
    summary: gate.passed
      ? iter.outputText.slice(0, 140) || `iter ${state.iteration} passed (+${insertions})`
      : gate.output.slice(0, 140) || `iter ${state.iteration} test failure`,
  });
  if (insertions === 0 && !iter.completedSignal && gate.passed) {
    ctx.stucknessHint = buildZeroDiffDiagnostic(state.iteration, iter.exitCode, iter.outputText);
  }
  ctx.samples.push({
    diffHash,
    errorHash: gate.passed ? "none" : errorOf(gate.output, gate.failing),
    exitCode: iter.exitCode,
  });
  ctx.logEntries.push(`### Iteration ${state.iteration}: tests=${gate.passed ? "pass" : "fail"}`);
}

/** Back to the builder with what the critic found, or the end of the loop. */
function refuseCandidate(
  state: LoopRunState,
  check: ProbeCheckOutcome,
  ctx: LoopFrontierState,
): { readonly accepted: false; readonly state: LoopRunState } {
  if (check.decision.action === "no_verdict") {
    ctx.emit(
      `✗ Loop stopped: no probe critic gave a verdict, so the change was not checked (${check.verdict.noVerdict}).`,
    );
    return { accepted: false, state: { ...state, status: "circuit_breaker" } };
  }
  ctx.testFeedback = check.decision.feedback;
  ctx.probeResumePending = true;
  const defectLines = check.verdict.defects.map((d) => `${d.location}: ${d.evidence}`);
  ctx.foldedMemory = recordCriticConstraints(ctx.foldedMemory, defectLines);
  if (check.decision.action === "resume_builder") {
    ctx.emit(
      `  ⚠ Probe critic rejected (${ctx.probeRounds}/${MAX_PROBE_ROUNDS}) — resuming: ${check.verdict.summary}`,
    );
    for (const line of criticDetails(check.verdict)) ctx.emit(line);
    return { accepted: false, state };
  }
  ctx.emit(`✗ Circuit breaker tripped (probe critic rejected after ${ctx.probeRounds} rounds).`);
  return { accepted: false, state: { ...state, status: "circuit_breaker" } };
}

/** Runs Probe-and-Resume Execution Critic before accepting `LOOP_COMPLETE` when `--audit-agent` is enabled. */
export async function verifyCandidateWithProbeCritic(
  state: LoopRunState,
  ctx: LoopFrontierState,
): Promise<{ readonly accepted: boolean; readonly state: LoopRunState }> {
  if (!ctx.opts.auditAgent || !ctx.ports.probeFork) return { accepted: true, state };
  ctx.probeRounds += 1;
  const { opts, repoRoot, fence, ports } = ctx;
  const check = await runProbeAndResumeCheck({
    opts,
    goal: state.goal,
    repoRoot,
    baseRef: state.loopStartCommit,
    round: ctx.probeRounds,
    maxRounds: MAX_PROBE_ROUNDS,
    fence,
    ports,
    emit: ctx.emit,
  });
  const nextState: LoopRunState = {
    ...state,
    inputTokens: state.inputTokens + check.usage.inputTokens,
    outputTokens: state.outputTokens + check.usage.outputTokens,
    costUsd: state.costUsd + check.usage.costUsd,
  };
  if (check.decision.action === "accept") {
    ctx.emit(`  ✓ Probe critic approved (round ${ctx.probeRounds}/${MAX_PROBE_ROUNDS})`);
    for (const line of criticDetails(check.verdict)) ctx.emit(line);
    return { accepted: true, state: nextState };
  }
  return refuseCandidate(nextState, check, ctx);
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
    foldedMemory: emptyFoldedMemory(),
    memTrace: emptyMemTrace(),
    testFeedback: "",
    stucknessHint: "",
    gateRefusal: { why: "", count: 0 },
    explorerPacket: "",
    builderSessionId: "",
    probeRounds: 0,
    probeResumePending: false,
  };
}
