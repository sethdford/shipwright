/**
 * The acceptance tests of a new branch, written while the plan is (ADR-0092). They come from the issue
 * alone, so neither waits for the other. The build takes the outcome instead of asking again, also when
 * no test could be locked. It is only in memory: a run that goes on elsewhere finds the lock on its branch.
 */
import type { Result } from "../../../shared/kernel/result";
import { shouldSkipStage } from "../domain/pipeline-machine";
import type { PipelineState } from "../domain/pipeline-types";
import { alsoSpent, type StageFailure, type StageUsage } from "../domain/stage-usage";
import { type PreparedAcceptance, prepareAcceptance } from "./pipeline-stage-acceptance";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

type Prepared = Result<PreparedAcceptance, StageFailure>;

interface Early {
  readonly runId: string;
  /** The commit that holds the locked tests. */
  readonly head: string;
  readonly outcome: Prepared;
}

const written = new WeakMap<object, Early>();

/** A person who still has to approve something before the build may send the plan back. */
function personComesFirst(state: PipelineState): boolean {
  const before = state.stages.findIndex((s) => s.id === "build");
  const asks = state.stages.slice(0, before + 1).some((s) => s.enabled && s.gate === "approve");
  return asks && !state.skipGates;
}

const buildComes = (state: PipelineState): boolean =>
  state.stages.some((s) => s.id === "build" && s.enabled && s.gate !== "skip") &&
  shouldSkipStage("build", state) === null;

/** The head of a branch that holds nothing yet; an older one may first need the base merged in. */
async function headOfNewBranch(state: PipelineState, ctx: StageContext): Promise<string | null> {
  const { git } = ctx.ports;
  const [head, fork] = await Promise.all([
    git.headSha(ctx.repoRoot),
    git.forkPoint?.(ctx.repoRoot, state.baseBranch),
  ]);
  return head.ok && head.value === fork ? fork : null;
}

async function writeEarly(state: PipelineState, ctx: StageContext): Promise<StageUsage> {
  if (ctx.opts.acceptanceMode === "off" || !buildComes(state) || personComesFirst(state)) return {};
  if (!(await headOfNewBranch(state, ctx))) return {};
  const testCmd = await resolvePipelineTestCmd(state, ctx);
  if (!testCmd.trim()) return {};
  ctx.emit("  The acceptance tests are written beside the plan");
  const outcome = await prepareAcceptance(state, ctx, testCmd);
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (head.ok) written.set(ctx.ports, { runId: state.runId, head: head.value, outcome });
  return (outcome.ok ? outcome.value.usage : outcome.error.usage) ?? {};
}

/** Runs the plan with the test writer beside it, and counts what both spent. */
export async function besideTests(
  state: PipelineState,
  ctx: StageContext,
  plan: () => Promise<Result<StageOutcome, StageFailure>>,
): Promise<Result<StageOutcome, StageFailure>> {
  const [planned, spent] = await Promise.all([plan(), writeEarly(state, ctx)]);
  return alsoSpent(planned, spent);
}

/** Its cost is already counted with the plan. */
const paid = (outcome: Prepared): Prepared =>
  outcome.ok
    ? { ok: true, value: { ...outcome.value, usage: {} } }
    : { ok: false, error: { ...outcome.error, usage: {} } };

/** What was written beside the plan, once, or the tests written now. */
export async function acceptanceFor(
  state: PipelineState,
  ctx: StageContext,
  testCmd: string,
): Promise<Prepared> {
  const early = written.get(ctx.ports);
  written.delete(ctx.ports);
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (early && head.ok && early.runId === state.runId && early.head === head.value)
    return paid(early.outcome);
  return prepareAcceptance(state, ctx, testCmd);
}
