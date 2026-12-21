import { type FenceToken, idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import {
  detectStuckness,
  evaluateMaxIterations,
  type LoopRunState,
  type LoopStatus,
  type StucknessSample,
} from "../domain/loop-convergence";
import { renderLoopStateMarkdown } from "../domain/loop-state";
import type { IterationSnapshot } from "../domain/progress";
import type { LoopPorts } from "../loop-ports";
import { executeLoopIteration, type IterationResult, runLoopTestGate } from "./loop-iteration";
import { journalTestGateAndProgress } from "./loop-progress";
import { acquireLoopLease, LOOP_LEASE_MS, prepareLoopRun } from "./loop-session";

export interface LoopResult {
  readonly runId: string;
  readonly status: LoopStatus;
  readonly iterations: number;
  readonly exitCode: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

interface LoopContext {
  readonly opts: LoopOptions;
  readonly repoRoot: string;
  readonly fence: FenceToken;
  readonly ports: LoopPorts;
  readonly emit: (line: string) => void;
  readonly dod: string;
  readonly recentLogs: string[];
  readonly samples: StucknessSample[];
  readonly progressHistory: IterationSnapshot[];
  readonly logEntries: string[];
  testFeedback: string;
  stucknessHint: string;
}

async function checkSignals(ports: LoopPorts, runId: string): Promise<"cancel" | "pause" | null> {
  const cancel = await ports.durability.signals.take(runId, "cancel");
  if (cancel.ok && cancel.value) return "cancel";
  const pause = await ports.durability.signals.take(runId, "pause");
  return pause.ok && pause.value ? "pause" : null;
}

async function commitCompletedWork(state: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const key = idempotencyKey("loop", state.runId, "commit", String(state.iteration));
  const begun = await ctx.ports.durability.sideEffects.begin(ctx.fence, key);
  let totalCommits = state.totalCommits;
  if (begun.ok && begun.value.state === "pending") {
    const res = await ctx.ports.git.autoCommit(ctx.repoRoot, `feat: ${state.goal.slice(0, 72)}`);
    if (res.ok && res.value) totalCommits++;
    await ctx.ports.durability.sideEffects.finish(ctx.fence, key, { committed: res.ok });
  }
  ctx.emit(`✓ LOOP_COMPLETE accepted on iteration ${state.iteration}/${state.maxIterations}`);
  return { ...state, totalCommits, status: "complete" };
}

async function checkStuckness(
  state: LoopRunState,
  insertions: number,
  ctx: LoopContext,
): Promise<LoopRunState> {
  const stuck = detectStuckness({
    iteration: state.iteration,
    maxIterations: state.maxIterations,
    testPassed: state.testPassed,
    qualityGatePassed: state.qualityGatePassed,
    diffLines: insertions,
    recentLogs: ctx.recentLogs,
    samples: ctx.samples,
  });
  if (!stuck.stuck) return state;
  ctx.stucknessHint = stuck.hint;
  ctx.emit(`  ⚠ Stuckness detected (${stuck.signals} signals): ${stuck.reasons.join("; ")}`);
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "loop.stuckness",
    at: new Date(ctx.ports.now()).toISOString(),
    data: { iteration: state.iteration, signals: stuck.signals, reasons: stuck.reasons },
  });
  return { ...state, stucknessCount: state.stucknessCount + 1 };
}

async function evaluateStopConditions(
  state: LoopRunState,
  lastOutput: string,
  insertions: number,
  ctx: LoopContext,
): Promise<LoopRunState> {
  const next = await checkStuckness(state, insertions, ctx);
  const maxCheck = evaluateMaxIterations(next, lastOutput);
  if (maxCheck.extendedBy > 0) {
    ctx.emit(
      `  ✓ Auto-extending: +${maxCheck.extendedBy} iterations (now ${maxCheck.nextMaxIterations})`,
    );
    return {
      ...next,
      maxIterations: maxCheck.nextMaxIterations,
      extensionCount: maxCheck.nextExtensionCount,
    };
  }
  if (maxCheck.stop) {
    ctx.emit(`⚠ ${maxCheck.reason ?? `Max iterations (${next.maxIterations}) reached.`}`);
    return { ...next, status: "max_iterations" };
  }
  if (next.consecutiveFailures >= next.circuitBreakerThreshold && !next.testPassed) {
    ctx.emit(`✗ Circuit breaker tripped: ${next.consecutiveFailures} stagnant iterations.`);
    return { ...next, status: "circuit_breaker" };
  }
  return next;
}

function advanceMetrics(
  prev: LoopRunState,
  iter: IterationResult,
  insertions: number,
  ctx: LoopContext,
): LoopRunState {
  const madeProgress = insertions >= ctx.opts.minProgressLines;
  ctx.emit(`  Git: +${insertions} insertions (progress: ${madeProgress ? "yes" : "minimal"})`);
  if (iter.secretLeaks.length > 0) {
    ctx.emit(`  ⚠ Potential secret leak detected: ${iter.secretLeaks.join(", ")}`);
  }
  return {
    ...prev,
    iteration: prev.iteration + 1,
    velocityHistory: [...prev.velocityHistory, insertions],
    consecutiveFailures: madeProgress ? 0 : prev.consecutiveFailures + 1,
    inputTokens: prev.inputTokens + iter.usage.inputTokens,
    outputTokens: prev.outputTokens + iter.usage.outputTokens,
    costUsd: prev.costUsd + iter.usage.costUsd,
    qualityGatePassed: iter.secretLeaks.length === 0 ? prev.qualityGatePassed : false,
  };
}

/** One line on what the agent returned, so a failed build shows why (#9060: 3 silent iterations). */
export function agentLine(iter: {
  readonly exitCode: number;
  readonly outputText: string;
}): string {
  const text = iter.outputText.replace(/\s+/g, " ").trim().slice(0, 300) || "(no output)";
  return `  Agent: ${iter.exitCode === 0 ? "ok" : "error"} — ${text}`;
}

async function finishIteration(
  prev: LoopRunState,
  iter: IterationResult,
  ctx: LoopContext,
): Promise<LoopRunState> {
  ctx.recentLogs.push(iter.outputText);
  ctx.emit(agentLine(iter));
  // Measured from the loop's start commit: the builder may `git commit`, and a diff against HEAD
  // then reads committed work as no progress, which tripped the stuckness breaker (#9060).
  const base = prev.loopStartCommit || undefined;
  const [insertions, diffHash] = await Promise.all([
    ctx.ports.git.diffStatInsertions(ctx.repoRoot, base),
    ctx.ports.git.diffHash(ctx.repoRoot, base),
  ]);
  const updated = advanceMetrics(prev, iter, insertions, ctx);
  const gate = await runLoopTestGate(ctx.opts, updated, ctx.repoRoot, ctx.ports);
  const state: LoopRunState = { ...updated, testPassed: gate.passed };
  ctx.testFeedback = gate.passed ? "" : gate.output;
  ctx.samples.push({
    diffHash,
    errorHash: gate.passed ? "none" : gate.output.slice(0, 120),
    exitCode: gate.passed ? iter.exitCode : 1,
  });
  ctx.logEntries.push(`### Iteration ${state.iteration}: tests=${gate.passed ? "pass" : "fail"}`);
  const { iteration, totalCommits } = state;
  const { stalledReason } = await journalTestGateAndProgress(
    ctx.opts,
    ctx.progressHistory,
    { iteration, insertions, totalCommits, gate, completedSignal: iter.completedSignal },
    ctx.fence,
    ctx.ports,
  );
  if (iter.completedSignal && gate.passed && state.qualityGatePassed) {
    return commitCompletedWork(state, ctx);
  }
  if (stalledReason) {
    ctx.emit(`✗ Circuit breaker tripped (progress stalled): ${stalledReason}`);
    return { ...state, status: "circuit_breaker" };
  }
  return evaluateStopConditions(state, iter.outputText, insertions, ctx);
}

async function runIterationCycle(state: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const sig = await checkSignals(ctx.ports, state.runId);
  if (sig) {
    const status: LoopStatus = sig === "cancel" ? "cancelled" : "paused";
    ctx.emit(`Loop ${status} by durable signal.`);
    return { ...state, status };
  }
  const budget = await ctx.ports.budget.checkDailyBudget();
  if (budget.ok && budget.value.exhausted) {
    const limitPart =
      budget.value.limitUsd !== null ? ` / $${budget.value.limitUsd.toFixed(2)}` : "";
    ctx.emit(
      `Budget exhausted ($${budget.value.spentUsd.toFixed(2)}${limitPart}) — stopping (LOOP BUDGET_EXHAUSTED)`,
    );
    await ctx.ports.durability.journal.append(ctx.fence, {
      type: "loop.budget_exhausted",
      at: new Date(ctx.ports.now()).toISOString(),
      data: { spentUsd: budget.value.spentUsd, limitUsd: budget.value.limitUsd },
    });
    return { ...state, status: "budget_exhausted" };
  }
  await ctx.ports.durability.queue.heartbeat(ctx.fence, LOOP_LEASE_MS);
  ctx.emit(`▸ Iteration ${state.iteration + 1}/${state.maxIterations}`);
  const iterRes = await executeLoopIteration(
    ctx.opts,
    state,
    ctx.repoRoot,
    ctx.fence,
    { testFeedback: ctx.testFeedback, stucknessHint: ctx.stucknessHint, dod: ctx.dod },
    ctx.ports,
  );
  return iterRes.ok ? finishIteration(state, iterRes.value, ctx) : { ...state, status: "failed" };
}

async function driveLoop(initial: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "loop.started",
    at: new Date(ctx.ports.now()).toISOString(),
    data: {
      goal: initial.goal,
      maxIterations: initial.maxIterations,
      loopStartCommit: initial.loopStartCommit,
    },
  });
  let state = initial;
  while (state.status === "running") {
    state = await runIterationCycle(state, ctx);
    const md = renderLoopStateMarkdown(
      state,
      new Date(ctx.ports.now()).toISOString(),
      ctx.logEntries,
    );
    await ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/loop-state.md`, md);
    if (state.status === "running" && ctx.opts.sleepBetweenIterationsMs > 0) {
      await ctx.ports.sleep(ctx.opts.sleepBetweenIterationsMs);
    }
  }
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: state.status === "complete" ? "loop.completed" : "loop.ended",
    at: new Date(ctx.ports.now()).toISOString(),
    data: { status: state.status, iterations: state.iteration, costUsd: state.costUsd },
  });
  return state;
}

function toLoopResult(final: LoopRunState): LoopResult {
  return {
    runId: final.runId,
    status: final.status,
    iterations: final.iteration,
    exitCode: final.status === "complete" ? 0 : 1,
    inputTokens: final.inputTokens,
    outputTokens: final.outputTokens,
    costUsd: final.costUsd,
  };
}

/** Runs the durable continuous agent loop backed by `Durability` (`WorkQueue`, `RunJournal`, `Signals`, `SideEffects`). */
export async function runLoop(
  opts: LoopOptions,
  ports: LoopPorts,
  emit: (line: string) => void,
): Promise<Result<LoopResult, AdapterError>> {
  const prepared = await prepareLoopRun(opts, ports);
  if (!prepared.ok) return prepared;
  const { repoRoot, initial, dod } = prepared.value;
  const fenceRes = await acquireLoopLease(ports, initial.runId);
  if (!fenceRes.ok) return fenceRes;
  const ctx: LoopContext = {
    opts,
    repoRoot,
    fence: fenceRes.value,
    ports,
    emit,
    dod,
    recentLogs: [],
    samples: [],
    progressHistory: [],
    logEntries: [],
    testFeedback: "",
    stucknessHint: "",
  };
  try {
    const final = await driveLoop(initial, ctx);
    await ports.durability.queue.complete(
      fenceRes.value,
      final.status === "complete" ? "succeeded" : "failed",
    );
    return ok(toLoopResult(final));
  } catch (cause) {
    await ports.durability.queue.complete(fenceRes.value, "failed");
    return err({ kind: "failed", message: String(cause) });
  }
}
