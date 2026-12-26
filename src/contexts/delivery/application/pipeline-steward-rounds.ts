/**
 * The rounds of the steward stage that change the PR: fixing failed checks and review comments
 * (ADR-0017), and merging the base branch in when the PR conflicts with it (ADR-0049). An agent
 * works in a disposable clone, its work comes back as a judged patch, and then the branch is pushed.
 */
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { BaseConflict, BaseMerge, BaseMergePort } from "../base-merge-port";
import type { PipelineState } from "../domain/pipeline-types";
import { branchRejectedReason } from "../domain/push-rejection";
import { stageCount, stageModel } from "../domain/stage-settings";
import { addUsage, type StageFailure, type StageUsage } from "../domain/stage-usage";
import { conflictBrief, type FixBrief } from "../domain/steward-brief";
import { keepBuildEvidence } from "./pipeline-evidence";
import { loopCostCap } from "./pipeline-run-budget";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";
import type { StewardReport } from "./steward";

const MAX_BRIEF_CHARS = 60_000;

type Out = StageResult;

/** The agent looked and left the code as it is. */
const NO_CHANGE = {
  kind: "failed",
  message: "steward: no change",
  nothingToRepair: true,
} as const;

const fail = (message: string) => err<AdapterError>({ kind: "failed", message });

function untrustedItem(label: string, text: string): string {
  const safe = text.replace(/<\/?untrusted_input[^>]*>/gi, "[redacted-tag]");
  return `<untrusted_input source="${label.replace(/["<>]/g, "'")}">\n${safe}\n</untrusted_input>`;
}

/** The fixer's goal: trusted instructions, then each failure or comment as an untrusted block. */
export function stewardFixGoal(brief: FixBrief): string {
  const parts = [brief.instructions, ...brief.items.map((i) => untrustedItem(i.label, i.text))];
  return parts.join("\n\n").slice(0, MAX_BRIEF_CHARS);
}

/** Pushes the PR branch. The key names the commit: a second steward pass counts its rounds from 1 again. */
async function pushHead(
  state: PipelineState,
  ctx: StageContext,
  sha: string,
): Promise<Result<true, AdapterError>> {
  const cur = await ctx.ports.git.currentBranch(ctx.repoRoot);
  const branch = state.branch || (cur.ok ? cur.value : "");
  if (!branch) return fail("steward: no branch to push");
  const key = idempotencyKey("pipeline", state.runId, "steward-push", sha);
  const pushed = await ctx.ports.githubWriter.pushBranch(ctx.fence, key, ctx.repoRoot, branch);
  return pushed.ok ? ok(true) : err(branchRejectedReason(branch, pushed.error) ?? pushed.error);
}

/** The checkout must be at the commit the PR shows, or the round would work on something else. */
async function requirePrHead(
  ctx: StageContext,
  report: StewardReport,
): Promise<Result<string, AdapterError>> {
  const base = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!base.ok || base.value === report.headSha) return base;
  return fail(`steward: local head ${base.value.slice(0, 12)} is not the PR head`);
}

/**
 * Runs the build loop in a clone of `repo` at `base` and applies its judged patch to `repo`. A
 * failure after the loop carries what the loop cost.
 */
async function agentRound(
  state: PipelineState,
  ctx: StageContext,
  work: { readonly repo: string; readonly base: string; readonly message: string },
  brief: FixBrief,
): Promise<Result<{ readonly sha: string; readonly usage: StageUsage }, StageFailure>> {
  const clone = await ctx.ports.handoff.prepare(work.repo, work.base);
  if (!clone.ok) return clone;
  try {
    await ctx.ports.handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    const built = await ctx.ports.loopRunner.runBuildLoop({
      repoDir: clone.value,
      goal: stewardFixGoal(brief),
      testCmd: await resolvePipelineTestCmd(state, ctx),
      maxIterations: stageCount(state, "steward", "max_iterations", 6),
      model: stageModel(state, "steward", ctx.opts.model, undefined),
      local: true,
      ...loopCostCap(state, ctx),
      issueNumber: state.issueNumber,
      lessonRun: { repoRoot: ctx.repoRoot, runId: state.runId },
    });
    if (!built.ok) return built;
    const usage = addUsage(built.value, {});
    const spent = (e: AdapterError) => err({ ...e, usage });
    const { repo, base, message } = work;
    const applied = await ctx.ports.handoff.exportAndApply(repo, base, clone.value, message);
    if (!applied.ok) return spent(applied.error);
    const { applied: changed, sha } = applied.value;
    if (!changed || !sha) return err({ ...NO_CHANGE, usage });
    await keepBuildEvidence(state, built.value.output, ctx);
    return ok({ sha, usage });
  } finally {
    await ctx.ports.handoff.cleanup(clone.value);
  }
}

/** One fix round: build loop in a disposable clone of the PR head, judged patch, push. */
export async function runFixRound(
  state: PipelineState,
  ctx: StageContext,
  report: StewardReport,
  round: number,
): Promise<Out> {
  if (!report.brief) return fail("steward: fix decision without a brief");
  const base = await requirePrHead(ctx, report);
  if (!base.ok) return base;
  const message = `fix: address CI and review feedback (steward round ${round})`;
  const work = { repo: ctx.repoRoot, base: base.value, message };
  const fixed = await agentRound(state, ctx, work, report.brief);
  if (!fixed.ok) return fixed;
  const pushed = await pushHead(state, ctx, fixed.value.sha);
  return pushed.ok ? ok(fixed.value.usage) : err({ ...pushed.error, usage: fixed.value.usage });
}

interface Merged {
  readonly commit: string;
  readonly usage: StageUsage;
}

/** An agent resolves the conflicted files of a draft checkout; the real checkout never holds markers. */
async function resolveConflict(
  state: PipelineState,
  ctx: StageContext,
  port: BaseMergePort,
  conflict: BaseConflict,
): Promise<Result<Merged, StageFailure>> {
  const { commit, files, unmarked } = conflict;
  if (unmarked.length > 0) {
    return fail(
      `steward: a person must resolve the conflict with ${state.baseBranch}: deleted on one side, or binary: ${unmarked.join(", ")}`,
    );
  }
  const draft = await port.openDraft(ctx.repoRoot, commit);
  if (!draft.ok) return draft;
  try {
    const message = `Merge ${state.baseBranch} and resolve the conflict`;
    const brief = conflictBrief(state.goal, files);
    const work = { repo: draft.value, base: commit, message };
    const resolved = await agentRound(state, ctx, work, brief);
    if (!resolved.ok) return resolved;
    const { usage } = resolved.value;
    const sealed = await port.seal(draft.value, conflict, message);
    return sealed.ok ? ok({ commit: sealed.value, usage }) : err({ ...sealed.error, usage });
  } finally {
    await port.closeDraft(ctx.repoRoot, draft.value);
  }
}

/** Moves the checked-out branch to its merge with the base, with an agent for the conflicts. */
async function takeBase(
  state: PipelineState,
  ctx: StageContext,
  port: BaseMergePort,
  merge: Exclude<BaseMerge, { kind: "current" }>,
): Promise<Result<Merged, StageFailure>> {
  if (merge.kind === "conflict") {
    ctx.emit(`  Resolving the conflict with ${state.baseBranch}: ${merge.files.join(", ")}`);
  }
  const done: Result<Merged, StageFailure> =
    merge.kind === "clean"
      ? ok({ commit: merge.commit, usage: {} })
      : await resolveConflict(state, ctx, port, merge);
  if (!done.ok) return done;
  const moved = await port.advance(ctx.repoRoot, done.value.commit);
  return moved.ok ? done : err({ ...moved.error, usage: done.value.usage });
}

/** One round that brings the base into the PR branch and pushes it. */
export async function mergeBaseRound(
  state: PipelineState,
  ctx: StageContext,
  report: StewardReport,
): Promise<Out> {
  const port = ctx.ports.baseMerge;
  if (!port) return fail("steward: cannot merge the base branch here");
  const head = await requirePrHead(ctx, report);
  if (!head.ok) return head;
  const merge = await port.merge(ctx.repoRoot, state.baseBranch);
  if (!merge.ok) return merge;
  if (merge.value.kind === "current") return ok({});
  const merged = await takeBase(state, ctx, port, merge.value);
  if (!merged.ok) return merged;
  const { commit, usage } = merged.value;
  const pushed = await pushHead(state, ctx, commit);
  return pushed.ok ? ok(usage) : err({ ...pushed.error, usage });
}

/**
 * Before a build: an earlier run's branch can conflict with the base, and a build on top of it could
 * never merge. A conflict that stays is left to the steward stage. The merge stage still leaves such
 * a PR to a person (ADR-0049). Returns what the agent cost.
 */
export async function resolveBaseConflict(
  state: PipelineState,
  ctx: StageContext,
): Promise<StageUsage> {
  const port = ctx.ports.baseMerge;
  if (!port || ctx.opts.noGithub) return {};
  const merge = await port.merge(ctx.repoRoot, state.baseBranch);
  if (!merge.ok || merge.value.kind !== "conflict") return {};
  const merged = await takeBase(state, ctx, port, merge.value);
  if (merged.ok) return merged.value.usage;
  ctx.emit(`  Going on without the new commits of ${state.baseBranch}: ${merged.error.message}`);
  return merged.error.usage ?? {};
}
