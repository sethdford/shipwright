import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import {
  detectStuckness,
  evaluateMaxIterations,
  type LoopRunState,
  type LoopStatus,
} from "../domain/loop-convergence";
import { renderLoopStateMarkdown } from "../domain/loop-state";
import { renderLoopUsage } from "../domain/stage-usage";
import type { LoopPorts } from "../loop-ports";
import { acceptAlreadyDone, commitCompletedWork, refuseDoneWithoutChange } from "./loop-completion";
import {
  buildIterationInput,
  checkLoopSignals,
  createLoopFrontierState,
  initializeLoopExplorer,
  type LoopFrontierState,
  readIterationGitSnapshot,
  recordIterationSignals,
  verifyCandidateWithProbeCritic,
} from "./loop-frontier";
import {
  agentLine,
  deniedLines,
  executeLoopIteration,
  type IterationResult,
  runLoopTestGate,
} from "./loop-iteration";
import { learnFromGate, noteLoopFinished, openWithLessons } from "./loop-lessons";
import { journalTestGateAndProgress } from "./loop-progress";
import { acquireLoopLease, LOOP_LEASE_MS, prepareLoopRun } from "./loop-session";
import { meteredAgent } from "./metered-agent";
import { withLeaseKeepAlive } from "./pipeline-lease";

export interface LoopResult {
  readonly runId: string;
  readonly status: LoopStatus;
  readonly iterations: number;
  readonly exitCode: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

type LoopContext = LoopFrontierState;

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
    ctx.emit(`  ⚠ Quality gate: ${iter.secretLeaks.join(", ")}`);
  }
  return {
    ...prev,
    iteration: prev.iteration + 1,
    velocityHistory: [...prev.velocityHistory, insertions],
    consecutiveFailures: madeProgress ? 0 : prev.consecutiveFailures + 1,
    inputTokens: prev.inputTokens + iter.usage.inputTokens,
    outputTokens: prev.outputTokens + iter.usage.outputTokens,
    costUsd: prev.costUsd + iter.usage.costUsd,
    // Re-judged each iteration on the whole diff since the loop started: once sticky, a single
    // flagged iteration refused every later LOOP_COMPLETE, and the loop ran until cancelled (#4566).
    qualityGatePassed: iter.secretLeaks.length === 0,
  };
}

/** Says why a LOOP_COMPLETE with green tests was refused, in the log and in the next prompt. */
function explainGateRefusal(state: LoopRunState, iter: IterationResult, ctx: LoopContext): void {
  if (state.qualityGatePassed) return;
  const why = iter.secretLeaks.join("; ");
  ctx.emit(`  ✗ LOOP_COMPLETE refused by the quality gate: ${why}`);
  ctx.stucknessHint = `Your LOOP_COMPLETE was refused: the diff since the loop started trips the quality gate (${why}). Remove what it flags, keep the tests green, then emit LOOP_COMPLETE again.`;
}

/** Decides on a LOOP_COMPLETE whose tests pass: refused, sent back by the critic, or committed. */
async function judgeCompletion(
  state: LoopRunState,
  iter: IterationResult,
  insertions: number,
  ctx: LoopContext,
): Promise<LoopRunState> {
  const refused = await refuseDoneWithoutChange(state, insertions, ctx);
  const probed = refused
    ? { accepted: false, state: refused }
    : await verifyCandidateWithProbeCritic(state, ctx);
  if (probed.accepted) return commitCompletedWork(probed.state, ctx);
  if (probed.state.status !== "running") return probed.state;
  return evaluateStopConditions(probed.state, iter.outputText, insertions, ctx);
}

async function finishIteration(
  prev: LoopRunState,
  iter: IterationResult,
  ctx: LoopContext,
): Promise<LoopRunState> {
  ctx.recentLogs.push(iter.outputText);
  for (const line of [agentLine(iter), ...deniedLines(iter.denied)]) ctx.emit(line);
  const { insertions, diffHash, fileHashes } = await readIterationGitSnapshot(
    prev.loopStartCommit || undefined,
    ctx,
  );
  const updated = advanceMetrics(prev, iter, insertions, ctx);
  const gate = await runLoopTestGate(ctx.opts, updated, ctx.repoRoot, ctx.ports);
  const state: LoopRunState = { ...updated, testPassed: gate.passed };
  recordIterationSignals(state, iter, insertions, diffHash, gate, ctx, fileHashes);
  await learnFromGate(state, iter, gate, fileHashes, ctx);
  const { iteration, totalCommits } = state;
  const { stalledReason } = await journalTestGateAndProgress(
    ctx.opts,
    ctx.progressHistory,
    { iteration, insertions, totalCommits, gate, completedSignal: iter.completedSignal },
    ctx.fence,
    ctx.ports,
  );
  const done = acceptAlreadyDone(state, iter, insertions, gate.passed, ctx);
  if (done) return done;
  if (iter.completedSignal && gate.passed) explainGateRefusal(state, iter, ctx);
  if (iter.completedSignal && gate.passed && state.qualityGatePassed) {
    return judgeCompletion(state, iter, insertions, ctx);
  }
  if (stalledReason) {
    ctx.emit(`✗ Circuit breaker tripped (progress stalled): ${stalledReason}`);
    return { ...state, status: "circuit_breaker" };
  }
  return evaluateStopConditions(state, iter.outputText, insertions, ctx);
}

async function runIterationCycle(state: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const sig = await checkLoopSignals(ctx.ports, state.runId);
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
  const lease = await ctx.ports.durability.queue.heartbeat(ctx.fence, LOOP_LEASE_MS);
  if (!lease.ok) {
    ctx.emit(`✗ Loop stopped: this run lost its lease (${lease.error.message}).`);
    return { ...state, status: "failed" };
  }
  ctx.emit(`▸ Iteration ${state.iteration + 1}/${state.maxIterations}`);
  const iterInput = buildIterationInput(state, budget.ok ? budget.value : null, ctx);
  const iterRes = await executeLoopIteration(
    ctx.opts,
    state,
    ctx.repoRoot,
    ctx.fence,
    iterInput,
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
  // An agent turn or a test run can outlast the lease, so it is renewed all through the work.
  const held = <T>(fn: () => Promise<T>) => withLeaseKeepAlive(ctx.ports, ctx.fence, fn);
  let state = await held(() => initializeLoopExplorer(initial, ctx));
  await openWithLessons(state, ctx);
  while (state.status === "running") {
    const before = state;
    state = await held(() => runIterationCycle(before, ctx));
    const md = renderLoopStateMarkdown(
      state,
      new Date(ctx.ports.now()).toISOString(),
      ctx.logEntries,
    );
    await ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/loop-state.md`, md);
    ctx.emit(renderLoopUsage(state));
    if (state.status === "running" && ctx.opts.sleepBetweenIterationsMs > 0) {
      await ctx.ports.sleep(ctx.opts.sleepBetweenIterationsMs);
    }
  }
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: state.status === "complete" ? "loop.completed" : "loop.ended",
    at: new Date(ctx.ports.now()).toISOString(),
    data: { status: state.status, iterations: state.iteration, costUsd: state.costUsd },
  });
  await noteLoopFinished(state, ctx);
  return state;
}

function toLoopResult(final: LoopRunState): LoopResult {
  return {
    runId: final.runId,
    status: final.status,
    iterations: final.iteration,
    exitCode: final.status === "complete" || final.status === "already_done" ? 0 : 1,
    inputTokens: final.inputTokens,
    outputTokens: final.outputTokens,
    costUsd: final.costUsd,
  };
}

/** Runs the durable continuous agent loop backed by `Durability` (`WorkQueue`, `RunJournal`, `Signals`, `SideEffects`). */
export async function runLoop(
  opts: LoopOptions,
  unmetered: LoopPorts,
  emit: (line: string) => void,
): Promise<Result<LoopResult, AdapterError>> {
  const agent = meteredAgent(unmetered.agent, unmetered.costs, opts.costIssue);
  const ports = { ...unmetered, agent };
  const prepared = await prepareLoopRun(opts, ports);
  if (!prepared.ok) return prepared;
  const { repoRoot, initial, dod } = prepared.value;
  const fenceRes = await acquireLoopLease(ports, initial.runId);
  if (!fenceRes.ok) return fenceRes;
  const ctx = createLoopFrontierState(opts, repoRoot, fenceRes.value, ports, emit, dod);
  try {
    const final = await driveLoop(initial, ctx);
    await ports.durability.queue.complete(
      fenceRes.value,
      final.status === "complete" || final.status === "already_done" ? "succeeded" : "failed",
    );
    return ok(toLoopResult(final));
  } catch (cause) {
    await ports.durability.queue.complete(fenceRes.value, "failed");
    return err({ kind: "failed", message: String(cause) });
  }
}
