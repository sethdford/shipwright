/** The build loop's side of learning from failures (ADR-0048). Most repairs happen here. */
import { type LoopRunState, withoutLoopMarkers } from "../domain/loop-convergence";
import type { LoopFrontierState } from "./loop-frontier";
import type { IterationResult } from "./loop-iteration";

type FileHashes = Readonly<Record<string, string>>;

/** The test command failed; `files` is the working tree the agent then went on from. */
export interface OpenLoopFailure {
  readonly error: string;
  readonly files: FileHashes;
}

const runOf = (state: LoopRunState, ctx: LoopFrontierState) => ({
  repoRoot: ctx.repoRoot,
  runId: state.runId,
});

/** Lessons for the goal, read before the first iteration. */
export async function openWithLessons(state: LoopRunState, ctx: LoopFrontierState): Promise<void> {
  const text = await ctx.ports.lessons?.recall(runOf(state, ctx), { task: state.goal });
  if (text) ctx.explorerPacket = [ctx.explorerPacket, text].filter(Boolean).join("\n\n");
}

const changedSince = (before: FileHashes, now: FileHashes): readonly string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => before[f] !== now[f]);

/**
 * A locked acceptance test fails until the feature exists, and a test that was already broken is
 * not this run's to fix. Neither failure is a mistake to learn from.
 */
function isExpected(output: string, ctx: LoopFrontierState): boolean {
  return (
    output.startsWith("[PRE-EXISTING]") || ctx.opts.lockedTests.some((t) => output.includes(t))
  );
}

/** Learns from one iteration's test run, and adds what earlier runs knew to the feedback. */
export async function learnFromGate(
  state: LoopRunState,
  iter: IterationResult,
  gate: { readonly passed: boolean; readonly output: string },
  files: FileHashes,
  ctx: LoopFrontierState,
): Promise<void> {
  const { lessons } = ctx.ports;
  if (!lessons) return;
  const run = runOf(state, ctx);
  const open = ctx.openFailure;
  if (gate.passed) {
    ctx.openFailure = undefined;
    const changed = open ? changedSince(open.files, files) : [];
    if (!open || changed.length === 0) return;
    await lessons.repaired(run, {
      ...{
        stage: "build",
        error: open.error,
        fix: withoutLoopMarkers(iter.outputText),
        files: changed,
      },
    });
    return;
  }
  if (isExpected(gate.output, ctx)) return;
  ctx.openFailure = { error: gate.output, files };
  await lessons.checkFailed(run, gate.output);
  const advice = await lessons.recall(run, { error: gate.output });
  if (advice) ctx.testFeedback = `${ctx.testFeedback}\n\n${advice}`;
}

export async function noteLoopFinished(final: LoopRunState, ctx: LoopFrontierState): Promise<void> {
  if (final.status === "cancelled" || final.status === "paused") return;
  await ctx.ports.lessons?.finished(runOf(final, ctx), {
    success: final.status === "complete" || final.status === "already_done",
    repairs: Math.max(0, final.iteration - 1),
    costUsd: final.costUsd,
  });
}
