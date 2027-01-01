import type { LoopRunState } from "../domain/loop-convergence";
import type { LoopFrontierState } from "./loop-frontier";

const CHECK_TIMEOUT_MS = 300_000;
/** A finding in a file the engineer may not change would otherwise hold the build for ever. */
const MAX_CHECK_ROUNDS = 2;
/** Checks that run side by side end in any order, so a short tail may hold only the one that passed. */
const SAID_CHARS = 12_000;

/**
 * Refuses a LOOP_COMPLETE while the repository's own quick checks (`check:build`) fail, or null when it
 * may go on to the critic. The engineer of issue 9457 was told to run them, ran one of them, and its pull
 * request failed on another: a repair there takes minutes and starts all checks again (ADR-0092).
 */
export async function refuseFailedCheck(
  state: LoopRunState,
  ctx: LoopFrontierState,
): Promise<LoopRunState | null> {
  const cmd = ctx.opts.checkCmd;
  if (!cmd) return null;
  const r = await ctx.ports.commands.run(cmd, ctx.repoRoot, CHECK_TIMEOUT_MS);
  if (r.ok && r.value.passed) return null;
  const rounds = ctx.checkRounds ?? 0;
  if (rounds >= MAX_CHECK_ROUNDS || state.iteration >= state.maxIterations) {
    ctx.emit(`  ⚠ \`${cmd}\` still fails; the checks of the pull request decide`);
    return null;
  }
  ctx.checkRounds = rounds + 1;
  ctx.emit(`  ✗ LOOP_COMPLETE refused: \`${cmd}\` fails (${ctx.checkRounds}/${MAX_CHECK_ROUNDS})`);
  const said = r.ok ? (r.value.output ?? r.value.tail).slice(-SAID_CHARS) : r.error.message;
  ctx.testFeedback = `The tests pass, but \`${cmd}\` fails, and the pull request would fail with it. Fix what it names, then emit LOOP_COMPLETE again.\n\n${said}`;
  ctx.cutChars = 0;
  ctx.probeResumePending = true;
  return state;
}
