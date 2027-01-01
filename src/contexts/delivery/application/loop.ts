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
import { withFallbackModel } from "./fallback-model";
import { checkBudgets } from "./loop-budget";
import { refuseFailedCheck } from "./loop-build-check";
import {
  acceptAlreadyDone,
  commitCompletedWork,
  endOnAccountRefusal,
  endOnObjection,
  type LoopResult,
  refuseAtGate,
  refuseDoneWithoutChange,
  toLoopResult,
} from "./loop-completion";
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
import { idleIterations, progressOf } from "./loop-idle";
import {
  agentLine,
  deniedLines,
  executeLoopIteration,
  fullOutput,
  type IterationResult,
} from "./loop-iteration";
import { learnFromGate, noteLoopFinished, openWithLessons } from "./loop-lessons";
import { journalTestGateAndProgress } from "./loop-progress";
import { acquireLoopLease, LOOP_LEASE_MS, prepareLoopRun } from "./loop-session";
import { runLoopTestGate } from "./loop-test-gate";
import { withMeteredAgent } from "./metered-agent";
import { hearDuringBuild } from "./person-notes";
import { withLeaseKeepAlive } from "./pipeline-lease";

export type { LoopResult } from "./loop-completion";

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
    const reason = maxCheck.reason ?? `Max iterations (${next.maxIterations}) reached.`;
    ctx.emit(`⚠ ${reason}`);
    return { ...next, status: "max_iterations" };
  }
  if (next.consecutiveFailures >= next.circuitBreakerThreshold && !next.testPassed) {
    ctx.emit(`✗ Circuit breaker tripped: ${next.consecutiveFailures} stagnant iterations.`);
    return { ...next, status: "circuit_breaker" };
  }
  const idle = idleIterations(ctx.samples);
  if (idle >= next.circuitBreakerThreshold) {
    // Green tests and no LOOP_COMPLETE: the agent says it cannot finish. Another call changes nothing.
    ctx.emit(`✗ Circuit breaker tripped: ${idle} iterations changed nothing.`);
    return { ...next, status: "circuit_breaker" };
  }
  return next;
}

function advanceMetrics(
  prev: LoopRunState,
  iter: IterationResult,
  insertions: number,
  diffHash: string,
  ctx: LoopContext,
): LoopRunState {
  const progress = progressOf(insertions, diffHash, ctx.samples, ctx.opts.minProgressLines);
  const madeProgress = progress === "yes";
  const said = progress === "none" ? "none: nothing changed since the last iteration" : progress;
  ctx.emit(`  Git: +${insertions} insertions (progress: ${said})`);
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

/** Decides on a LOOP_COMPLETE whose tests pass: refused, sent back by the critic, or committed. */
async function judgeCompletion(
  state: LoopRunState,
  iter: IterationResult,
  insertions: number,
  ctx: LoopContext,
): Promise<LoopRunState> {
  const refused =
    (await refuseDoneWithoutChange(state, insertions, ctx)) ??
    (await refuseFailedCheck(state, ctx));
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
  const said = ctx.opts.verbose ? fullOutput(iter) : agentLine(iter);
  for (const line of [said, ...deniedLines(iter.denied)]) ctx.emit(line);
  const { insertions, diffHash, fileHashes } = await readIterationGitSnapshot(
    prev.loopStartCommit || undefined,
    ctx,
  );
  const updated = advanceMetrics(prev, iter, insertions, diffHash, ctx);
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
  const done =
    acceptAlreadyDone(state, iter, insertions, gate.passed, ctx) ??
    endOnObjection(state, iter, ctx);
  if (done) return done;
  if (iter.completedSignal && gate.passed) {
    if (state.qualityGatePassed) return judgeCompletion(state, iter, insertions, ctx);
    const refused = refuseAtGate(state, iter, ctx);
    if (refused.status !== "running") return refused;
  }
  if (stalledReason) {
    ctx.emit(`✗ Circuit breaker tripped (progress stalled): ${stalledReason}`);
    return { ...state, status: "circuit_breaker" };
  }
  return evaluateStopConditions(state, iter.outputText, insertions, ctx);
}

/** Adds to the goal what a person has written to this run since the last iteration. */
async function withPersonNotes(state: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const { pipelineRunId, durability } = ctx.ports;
  if (!pipelineRunId) return state;
  const notes = await hearDuringBuild(durability.signals, pipelineRunId);
  if (!notes) return state;
  ctx.emit("  ✉ A person wrote to this run; the engineer reads it now");
  return { ...state, goal: `${state.goal}\n\n${notes}` };
}

async function runIterationCycle(before: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const sig = await checkLoopSignals(ctx.ports, before.runId);
  if (sig) {
    const status: LoopStatus = sig === "cancel" ? "cancelled" : "paused";
    ctx.emit(`Loop ${status} by durable signal.`);
    return { ...before, status };
  }
  const state = await withPersonNotes(before, ctx);
  const budget = await checkBudgets(state, ctx);
  if (budget.stop) return { ...state, status: "budget_exhausted" };
  const lease = await ctx.ports.durability.queue.heartbeat(ctx.fence, LOOP_LEASE_MS);
  if (!lease.ok) {
    ctx.emit(`✗ Loop stopped: this run lost its lease (${lease.error.message}).`);
    return { ...state, status: "failed" };
  }
  ctx.emit(`▸ Iteration ${state.iteration + 1}/${state.maxIterations}`);
  const iterInput = buildIterationInput(state, budget.status, ctx);
  const iterRes = await executeLoopIteration(
    ctx.opts,
    state,
    ctx.repoRoot,
    ctx.fence,
    iterInput,
    ctx.ports,
  );
  if (!iterRes.ok) return { ...state, status: "failed" };
  const refused = endOnAccountRefusal(state, iterRes.value, ctx);
  return refused ?? finishIteration(state, iterRes.value, ctx);
}

async function driveLoop(initial: LoopRunState, ctx: LoopContext): Promise<LoopRunState> {
  const { goal, maxIterations, loopStartCommit } = initial;
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "loop.started",
    at: new Date(ctx.ports.now()).toISOString(),
    data: { goal, maxIterations, loopStartCommit, pipeline_run: ctx.ports.pipelineRunId },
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

/** Runs the durable continuous agent loop backed by `Durability` (`WorkQueue`, `RunJournal`, `Signals`, `SideEffects`). */
export async function runLoop(
  opts: LoopOptions,
  unmetered: LoopPorts,
  emit: (line: string) => void,
): Promise<Result<LoopResult, AdapterError>> {
  const ports = withMeteredAgent(withFallbackModel(unmetered, opts.fallbackModel), opts.costIssue);
  const prepared = await prepareLoopRun(opts, ports);
  if (!prepared.ok) return prepared;
  const { repoRoot, initial, dod } = prepared.value;
  const fenceRes = await acquireLoopLease(ports, initial.runId);
  if (!fenceRes.ok) return fenceRes;
  const ctx = createLoopFrontierState(opts, repoRoot, fenceRes.value, ports, emit, dod);
  try {
    const result = toLoopResult(await driveLoop(initial, ctx));
    const outcome = result.exitCode === 0 ? "succeeded" : "failed";
    await ports.durability.queue.complete(fenceRes.value, outcome);
    return ok(result);
  } catch (cause) {
    await ports.durability.queue.complete(fenceRes.value, "failed");
    return err({ kind: "failed", message: String(cause) });
  }
}
