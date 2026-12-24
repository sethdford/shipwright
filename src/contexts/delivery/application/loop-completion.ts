import { idempotencyKey } from "../../../shared/kernel/durability";
import { usageLimitLine } from "../../../shared/kernel/usage-limit-line";
import type { LoopRunState, LoopStatus } from "../domain/loop-convergence";
import { alreadyDoneEvidence } from "../domain/loop-markers";
import { LOOP_ACCOUNT_REFUSED } from "../domain/stage-usage";
import { objectionIn, objectionLine } from "../domain/test-objection";
import type { LoopFrontierState } from "./loop-frontier";
import { agentLine, type IterationResult } from "./loop-iteration";

export interface LoopResult {
  readonly runId: string;
  readonly status: LoopStatus;
  readonly iterations: number;
  readonly exitCode: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export function toLoopResult(final: LoopRunState): LoopResult {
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

const NOTHING_CHANGED_HINT =
  "You said LOOP_COMPLETE, but nothing in the repository has changed since this loop started. " +
  "Make the change. If the goal was already met before you started, output one line " +
  "`ALREADY_DONE: <evidence>` naming the file:line or commit that proves it.";

/** Commits the accepted work. The run is only complete once the commit is known to exist. */
export async function commitCompletedWork(
  state: LoopRunState,
  ctx: LoopFrontierState,
): Promise<LoopRunState> {
  const { git, durability } = ctx.ports;
  const fail = (why: string): LoopRunState => {
    ctx.emit(`✗ The work passed but is not committed (${why}). It is still in the working tree.`);
    return { ...state, status: "failed" };
  };
  const key = idempotencyKey("loop", state.runId, "commit", String(state.iteration));
  const begun = await durability.sideEffects.begin(ctx.fence, key);
  if (!begun.ok) return fail(`this run lost its lease: ${begun.error.message}`);
  let totalCommits = state.totalCommits;
  if (begun.value.state === "pending") {
    const res = await git.autoCommit(ctx.repoRoot, `feat: ${state.goal.slice(0, 72)}`);
    if (!res.ok) return fail(res.error.message);
    if (res.value) totalCommits++;
    await durability.sideEffects.finish(ctx.fence, key, { committed: true });
  }
  ctx.emit(`✓ LOOP_COMPLETE accepted on iteration ${state.iteration}/${state.maxIterations}`);
  return { ...state, totalCommits, status: "complete" };
}

/**
 * Ends the loop when the model refused the account (sign-in, credit) or a usage limit stopped it: the
 * next iteration would be refused too, after another full test run. Null when the agent had its turn.
 */
export function endOnAccountRefusal(
  state: LoopRunState,
  iter: IterationResult,
  ctx: LoopFrontierState,
): LoopRunState | null {
  if (iter.agentFailure !== "auth" && iter.agentFailure !== "usage_limit") return null;
  ctx.emit(agentLine(iter));
  if (iter.agentFailure === "usage_limit") ctx.emit(usageLimitLine(iter.outputText));
  else ctx.emit(LOOP_ACCOUNT_REFUSED);
  return {
    ...state,
    iteration: state.iteration + 1,
    inputTokens: state.inputTokens + iter.usage.inputTokens,
    outputTokens: state.outputTokens + iter.usage.outputTokens,
    costUsd: state.costUsd + iter.usage.costUsd,
    status: "failed",
  };
}

/** Ends the loop when the agent objects to a locked test that fails: more iterations change nothing. */
export function endOnObjection(
  state: LoopRunState,
  iter: IterationResult,
  ctx: LoopFrontierState,
): LoopRunState | null {
  if (state.testPassed || ctx.opts.lockedTests.length === 0) return null;
  const why = objectionIn(iter.outputText);
  if (!why) return null;
  ctx.emit(objectionLine(why));
  return { ...state, status: "failed" };
}

/**
 * Says why a LOOP_COMPLETE with green tests was refused, in the log and in the next prompt. An agent
 * that leaves the same finding again and again won't remove it: that ends the loop.
 */
export function refuseAtGate(
  state: LoopRunState,
  iter: IterationResult,
  ctx: LoopFrontierState,
): LoopRunState {
  const why = iter.secretLeaks.join("; ");
  ctx.emit(`  ✗ LOOP_COMPLETE refused by the quality gate: ${why}`);
  ctx.stucknessHint = `Your LOOP_COMPLETE was refused: the diff since the loop started trips the quality gate (${why}). Remove what it flags, keep the tests green, then emit LOOP_COMPLETE again.`;
  const count = ctx.gateRefusal.why === why ? ctx.gateRefusal.count + 1 : 1;
  ctx.gateRefusal = { why, count };
  if (count < state.circuitBreakerThreshold) return state;
  ctx.emit(`✗ Circuit breaker tripped: the quality gate refused ${count} times in a row (${why}).`);
  return { ...state, status: "circuit_breaker" };
}

/** Nothing to change is an answer, not a stall: end here instead of tripping stuck detection. */
export function acceptAlreadyDone(
  state: LoopRunState,
  iter: IterationResult,
  insertions: number,
  testsPassed: boolean,
  ctx: LoopFrontierState,
): LoopRunState | null {
  const evidence = alreadyDoneEvidence(iter.outputText);
  if (!evidence || insertions !== 0 || !testsPassed) return null;
  ctx.emit(`✓ ALREADY_DONE accepted on iteration ${state.iteration}: ${evidence}`);
  return { ...state, status: "already_done" };
}

/**
 * Line counts miss binary, mode and untracked changes, so a zero is checked against the diff and the
 * status too. The loop's own files under `.claude/` are not the agent's work.
 */
async function nothingChanged(
  state: LoopRunState,
  insertions: number,
  ctx: LoopFrontierState,
): Promise<boolean> {
  if (insertions > 0) return false;
  const { git } = ctx.ports;
  const diff = await git.diffText(ctx.repoRoot, state.loopStartCommit || undefined);
  if (diff.trim()) return false;
  const status = (await git.statusShort(ctx.repoRoot)).split("\n").map((l) => l.trim());
  return status.every((l) => !l || /^\S+\s+"?\.claude\//.test(l));
}

/**
 * Refuses a LOOP_COMPLETE when nothing changed since the loop started, or null when the claim may go on
 * to the critic. The agent is told why and tries again, until the circuit breaker threshold.
 */
export async function refuseDoneWithoutChange(
  state: LoopRunState,
  insertions: number,
  ctx: LoopFrontierState,
): Promise<LoopRunState | null> {
  if (!(await nothingChanged(state, insertions, ctx))) return null;
  ctx.emit("  ✗ LOOP_COMPLETE refused: nothing has changed since the loop started");
  ctx.stucknessHint = NOTHING_CHANGED_HINT;
  if (state.consecutiveFailures < state.circuitBreakerThreshold) return state;
  ctx.emit(`✗ Circuit breaker tripped: ${state.consecutiveFailures} iterations changed nothing.`);
  return { ...state, status: "circuit_breaker" };
}
