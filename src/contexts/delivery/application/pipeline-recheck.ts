/**
 * A pull request that the steward changed is checked again as it is now (ADR-0087). Its receipt is for the
 * commit before, so without this it always waited for a person, also after a one-line lint fix. The merge
 * rule stays the same: it gets the evidence of a second full look at the new commit, or none.
 */
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { stageOff } from "../domain/stage-settings";
import { addUsage, alsoSpent, type StageUsage } from "../domain/stage-usage";
import { STEWARD_MARK } from "../domain/steward-reviews";
import { couldMergeAlone } from "../domain/test-gaps";
import { spentToday } from "./pipeline-budget-gate";
import { budgetOf } from "./pipeline-run-budget";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";
import { writeReceipt } from "./pipeline-stage-pr";
import { prNumberFromUrl, runStewardStage } from "./pipeline-stage-steward";
import { sizeOf } from "./pipeline-test-round";

type RunStage = (stage: StageId, state: PipelineState, ctx: StageContext) => Promise<StageResult>;

/** The stages that say something about the code, in the order of a run. */
const CHECKS: readonly StageId[] = ["test", "review", "compound_quality", "audit"];
/** Without these two there is nothing that a receipt could say. */
const NEEDED: readonly StageId[] = ["test", "review"];

const isOn = (state: PipelineState, id: StageId): boolean =>
  state.stages.some((s) => s.id === id && s.enabled);

const receiptOf = (ctx: StageContext) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/proof-receipt.json`;

/** The commit of the checkout when the receipt is not for it, else null. */
async function uncheckedHead(ctx: StageContext): Promise<string | null> {
  const [head, raw] = await Promise.all([
    ctx.ports.git.headSha(ctx.repoRoot),
    ctx.ports.artifacts.read(receiptOf(ctx)),
  ]);
  const checked = tryJsonObject(raw.ok ? raw.value : undefined)?.commitSha;
  if (!head.ok) return "unknown";
  return checked === head.value ? null : head.value;
}

/** A person merges this change whatever the checks say, so a second look would only cost money. */
async function waitsAnyway(state: PipelineState, ctx: StageContext): Promise<boolean> {
  if (!isOn(state, "merge") || stageOff(state, "merge", "auto_merge")) return true;
  if (state.passedOnRerun || state.lockedTestsReplaced) return true;
  if (await ctx.ports.baseMerge?.holdsResolvedConflict(ctx.repoRoot, state.baseBranch)) return true;
  const size = await sizeOf(state, ctx);
  return !size || !couldMergeAlone(size);
}

/** Why the changed pull request is not checked again, or "" when it is. */
async function whyNot(state: PipelineState, ctx: StageContext): Promise<string> {
  if (stageOff(state, "steward", "recheck")) return "the template sets steward.recheck to false";
  if (!NEEDED.every((id) => isOn(state, id))) return "the template has no test and review stage";
  const { spent, limit } = budgetOf(state, ctx);
  if (spent >= limit || (await spentToday(ctx))) return "there is no budget left to check it again";
  return "";
}

/** Nothing that was found out about the earlier commit counts, and no stage may add a commit. */
function forgetChecks(state: PipelineState): PipelineState {
  const stages = state.stages.map((s) =>
    s.id === "test" ? { ...s, config: { ...s.config, close_gaps: false } } : s,
  );
  const unknown = {
    testsPassed: false,
    reviewApproved: false,
    lockedTestConcern: "",
    unaskedChange: "",
  };
  return { ...state, ...unknown, oldFailures: [], stages };
}

interface Checked {
  readonly updates: Partial<PipelineState>;
  readonly usage: StageUsage;
  /** What a check found, or why there is no receipt; "" when all is well. */
  readonly problem: string;
}

async function runChecks(
  state: PipelineState,
  ctx: StageContext,
  runStage: RunStage,
): Promise<Checked> {
  let now = forgetChecks(state);
  let updates: Partial<PipelineState> = {};
  let usage: StageUsage = {};
  for (const stage of CHECKS.filter((id) => isOn(state, id))) {
    const res = await runStage(stage, now, ctx);
    const cost = (res.ok ? res.value : res.error.usage) ?? {};
    usage = addUsage(usage, cost);
    if (!res.ok) return { updates, usage, problem: `${stage} failed on it: ${res.error.message}` };
    updates = { ...updates, ...res.value.updates };
    now = { ...now, ...res.value.updates, costUsd: now.costUsd + (cost.costUsd ?? 0) };
  }
  const blocked = await writeReceipt(now, ctx);
  // A run that is killed right here must not find a receipt that it may merge with.
  if (blocked) await ctx.ports.artifacts.remove(receiptOf(ctx));
  return { updates, usage, problem: blocked ?? "" };
}

/** Says on the pull request that its description is about an earlier commit. */
async function sayChecked(state: PipelineState, head: string, ctx: StageContext): Promise<void> {
  const pr = prNumberFromUrl(state.prUrl);
  if (pr === null) return;
  const did = CHECKS.filter((id) => isOn(state, id)).join(", ");
  const body = `**Checked again.** The steward changed this pull request after it was opened, so these stages ran again on the new commit and passed: ${did}. The new receipt is for commit ${head}.\n${STEWARD_MARK} rechecked -->`;
  const key = idempotencyKey("pipeline", state.runId, "rechecked", String(pr), head);
  const said = await ctx.ports.githubWriter.commentOnIssue(ctx.fence, key, pr, body);
  if (!said.ok) ctx.emit(`  Could not comment on the PR: ${said.error.message}`);
}

async function recheck(
  state: PipelineState,
  head: string,
  ctx: StageContext,
  runStage: RunStage,
): Promise<{ readonly updates: Partial<PipelineState>; readonly usage: StageUsage }> {
  const reason = await whyNot(state, ctx);
  if (reason) return { updates: { notRechecked: reason }, usage: {} };
  ctx.emit("  The steward changed the PR, so its tests, review and audit run again");
  const { updates, usage, problem } = await runChecks(state, ctx, runStage);
  const after = await ctx.ports.git.headSha(ctx.repoRoot);
  const same = after.ok && after.value === head;
  const why = problem || (same ? "" : "its commit changed while it was checked");
  if (why) ctx.emit(`  \u26a0 The changed PR waits for a person: ${why.split("\n")[0]}`);
  else await sayChecked(state, head, ctx);
  return { updates: { ...updates, notRechecked: why }, usage };
}

/** Why a change of an earlier pass needs a person: one asked for it, or nobody knows any more who did. */
function whatEarlierPassLeft(state: PipelineState, changedBefore: string | null): string {
  if (changedBefore === null) return "";
  if (changedBefore === state.stewardStoppedAt) return state.notRechecked ?? "";
  return "an earlier, interrupted steward pass changed it";
}

/**
 * The `steward` stage. When it ends green on a commit that nobody checked, the checks run again. It never
 * fails for what they find: the pull request then waits for a person, with the reason.
 */
export async function runStewardAndRecheck(
  state: PipelineState,
  ctx: StageContext,
  runStage: RunStage,
): Promise<StageResult> {
  if (ctx.opts.noGithub) return runStewardStage(state, ctx);
  const changedBefore = await uncheckedHead(ctx);
  const done = await runStewardStage(state, ctx);
  if (!done.ok) return done;
  const head = await uncheckedHead(ctx);
  const now = {
    ...state,
    ...done.value.updates,
    costUsd: state.costUsd + (done.value.costUsd ?? 0),
  };
  if (head === null || (await waitsAnyway(now, ctx))) return done;
  const held = done.value.updates?.notRechecked || whatEarlierPassLeft(state, changedBefore);
  const { updates, usage } = held
    ? { updates: { notRechecked: held }, usage: {} }
    : await recheck(now, head, ctx, runStage);
  const all = { ...done.value, updates: { ...done.value.updates, ...updates } };
  return alsoSpent({ ok: true, value: all }, usage);
}
