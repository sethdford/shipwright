/**
 * The pipeline's `merge` stage (ADR-0047). A PR merges without a person only when the steward saw it
 * green, a fresh look agrees, and the proved rule `autoMergeAllowed` (ADR-0046) accepts evidence about
 * exactly the commit that gets merged. Otherwise the PR stays open and the run waits for a person.
 */
import { idempotencyKey } from "../../../shared/kernel/durability";
import { checkReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { err, ok } from "../../../shared/kernel/result";
import { detectSpecSatisficing, openObligations } from "../../planning";
import { notGenerated } from "../domain/change-size";
import { highRiskReasons } from "../domain/high-risk-paths";
import type { PipelineState } from "../domain/pipeline-types";
import {
  evaluateTrustTier,
  type MergeFacts,
  mergeFacts,
  type TrustEvaluationInput,
} from "../domain/proof-attestation";
import { MAX_DIFF_CHARS, type ProofReceipt } from "../domain/proof-receipt";
import { stageOff } from "../domain/stage-settings";
import { alsoSpent } from "../domain/stage-usage";
import { EMPTY_HISTORY } from "../domain/steward-policy";
import { STEWARD_MARK } from "../domain/steward-reviews";
import type { StewardPorts } from "../ports";
import { untilGithubAnswers } from "./pipeline-github-patience";
import { holdsOf } from "./pipeline-merge-holds";
import { measureMutationScore } from "./pipeline-merge-mutation";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";
import { inspect, prNumberFromUrl, runStewardStage, stewardPorts } from "./pipeline-stage-steward";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

type Out = StageResult;

export interface MergeVerdict {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
  /** What the proved rule was asked; missing when the evidence was refused before that. */
  readonly facts?: MergeFacts;
  /** Questions from comparing words of the request with the change: listed on the PR, never a hold (ADR-0077). */
  readonly questions?: readonly string[];
}

const fail = (message: string): Out => err({ kind: "failed", message });
const refuse = (...reasons: string[]): MergeVerdict => ({ allowed: false, reasons });

/** The receipt for this commit and whether a trusted key sealed exactly this content, or why there is none. */
async function loadReceipt(
  headSha: string,
  ctx: StageContext,
): Promise<{ readonly receipt: ProofReceipt; readonly signed: boolean } | string> {
  const dir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [raw, sealRaw] = await Promise.all([
    ctx.ports.artifacts.read(`${dir}/proof-receipt.json`),
    ctx.ports.artifacts.read(`${dir}/receipt-seal.json`),
  ]);
  const receipt = tryJsonObject(raw.ok ? raw.value : undefined) as ProofReceipt | undefined;
  if (!receipt?.verification) return "there is no proof receipt for the PR's current commit";
  if (receipt.commitSha !== headSha) {
    return "the proof receipt is for an earlier commit: the PR changed after it was reviewed, by a fix round or by merging the base branch in";
  }
  const { digests, ...body } = receipt;
  const content = JSON.stringify({
    ...body,
    patchSha256: digests?.patchSha256,
    testOutputSha256: digests?.testOutputSha256,
  });
  const digest = ctx.ports.intelligence?.sha256?.(content) ?? "";
  const seal = tryJsonObject(sealRaw.ok ? sealRaw.value : undefined)?.seal;
  const { receiptKeys } = ctx.ports;
  const check = await checkReceiptSeal(receiptKeys, "pipeline-receipt", digest, seal);
  return { receipt, signed: check.trusted };
}

async function loadScope(state: PipelineState, headSha: string, ctx: StageContext) {
  const { git } = ctx.ports;
  const head = await git.headSha(ctx.repoRoot);
  if (!head.ok || head.value !== headSha) return null;
  const [files, size] = await Promise.all([
    git.changedFiles?.(ctx.repoRoot, state.baseBranch),
    git.countedSize?.(ctx.repoRoot, state.baseBranch),
  ]);
  return files && files.length > 0 && size ? { filesChanged: files, size } : null;
}

function askRule(input: TrustEvaluationInput): MergeVerdict {
  const { autoMergeAllowed: allowed, reasons } = evaluateTrustTier(input);
  return { allowed, reasons, facts: mergeFacts(input) };
}

/** Why green checks and an approval are not enough to merge without a person, or "". */
function doubtsAbout(state: PipelineState): string {
  if (state.passedOnRerun)
    return `these checks failed and then passed on the same code: ${state.passedOnRerun}`;
  if (state.lockedTestConcern)
    return `the review questions a locked acceptance test: ${state.lockedTestConcern}`;
  if (state.unaskedChange)
    return `the change does something that nobody asked for: ${state.unaskedChange}`;
  if (state.notRechecked) return `the steward stage leaves it to a person: ${state.notRechecked}`;
  return state.lockedTestsReplaced
    ? `the acceptance tests were replaced during the run: ${state.lockedTestsReplaced}`
    : "";
}

/** Asks the proved rule. Mutation tests are slow, so they run only when nothing else says no. */
export async function judgeMerge(
  state: PipelineState,
  headSha: string,
  ctx: StageContext,
): Promise<MergeVerdict> {
  if (stageOff(state, "merge", "auto_merge")) {
    return refuse("the template sets merge.auto_merge to false, so a person merges");
  }
  const doubt = doubtsAbout(state);
  const scope = await loadScope(state, headSha, ctx);
  if (doubt) return refuse(doubt, ...highRiskReasons(scope?.filesChanged ?? []));
  if (!scope) return refuse("the size of the change at the PR's current commit is unknown");
  const diff = (await ctx.ports.git.diffText?.(ctx.repoRoot, state.baseBranch)) ?? "";
  if (!diff || diff.length >= MAX_DIFF_CHARS) return refuse("the change was not checked in full");
  const holds = await holdsOf(state, scope, diff, ctx);
  if (holds.length > 0) return refuse(...holds, ...highRiskReasons(scope.filesChanged));
  const verdict = await judgeEvidence(scope, diff, headSha, state, ctx);
  const questions = wordQuestions(state, diff);
  return questions.length > 0 ? { ...verdict, questions } : verdict;
}

/** What a person may want to check, from words of the request that the change does not answer. */
function wordQuestions(state: PipelineState, diff: string): string[] {
  const request = [state.goal, state.issueBody].filter(Boolean).join("\n");
  const open = openObligations(detectSpecSatisficing(request, diff), diff);
  return open.map((f) => `${f.message} ${f.counterfactualChallenge}`);
}

type Scope = NonNullable<Awaited<ReturnType<typeof loadScope>>>;

async function judgeEvidence(
  scope: Scope,
  diff: string,
  headSha: string,
  state: PipelineState,
  ctx: StageContext,
): Promise<MergeVerdict> {
  const loaded = await loadReceipt(headSha, ctx);
  if (typeof loaded === "string") return refuse(loaded, ...highRiskReasons(scope.filesChanged));
  const { mutation: _claimed, ...receipt } = loaded.receipt;
  const input: TrustEvaluationInput = { ...scope, receipt, signed: loaded.signed };
  const first = askRule(input);
  if (first.allowed) return first;
  const perfect = { scorePct: 100, killed: 1, survived: 0, total: 1, verdict: "pass" as const };
  const best = askRule({ ...input, receipt: { ...receipt, mutation: perfect } });
  if (!best.allowed) return best;
  const files = notGenerated(scope.filesChanged, scope.size);
  const testCmd = await resolvePipelineTestCmd(state, ctx);
  const { summary, note } = await measureMutationScore(headSha, files, diff, testCmd, ctx);
  if (!summary) return refuse(`there is no mutation score: ${note}`);
  const last = askRule({ ...input, receipt: { ...receipt, mutation: summary } });
  return last.allowed || !note ? last : { ...last, reasons: [...last.reasons, note] };
}

/** Journals the decision with its evidence, so that the proved rule can be asked again (a bake does). */
async function recordVerdict(pr: number, headSha: string, v: MergeVerdict, ctx: StageContext) {
  const at = new Date(ctx.ports.now()).toISOString();
  const { allowed, reasons, questions = [] } = v;
  const data = { pr, headSha, allowed, reasons, questions, facts: v.facts ?? null };
  return ctx.ports.durability.journal.append(ctx.fence, {
    type: "pipeline.merge_verdict",
    at,
    data,
  });
}

/** The comment that tells a person why the PR waits. File names come from the change: inert text. */
export function waitingComment(headSha: string, reasons: readonly string[]): string {
  const inert = (s: string) => s.replace(/[`\r\n]/g, " ").slice(0, 300);
  return [
    "**Waiting for a person to merge.** The checks are green, but Shipwright does not merge this change by itself:",
    "",
    "```text",
    ...reasons.slice(0, 10).map((r) => `- ${inert(r)}`),
    "```",
    "",
    `Commit: ${headSha}. To go ahead, merge this pull request. Or run \`shipwright pipeline approve merge\` and then \`shipwright pipeline resume\` in the checkout where the run started.`,
    `${STEWARD_MARK} merge-wait -->`,
  ].join("\n");
}

async function waitForPerson(
  state: PipelineState,
  pr: number,
  headSha: string,
  reasons: readonly string[],
  ctx: StageContext,
): Promise<Out> {
  ctx.emit(`  PR #${pr} is green and waits for a person:`);
  for (const r of reasons) ctx.emit(`    ${r}`);
  const key = idempotencyKey("pipeline", state.runId, "merge-wait", String(pr), headSha);
  const body = waitingComment(headSha, reasons);
  const said = await ctx.ports.githubWriter.commentOnIssue(ctx.fence, key, pr, body);
  if (!said.ok) ctx.emit(`  Could not comment on the PR: ${said.error.message}`);
  return ok({ needsApproval: true });
}

/** True when the base moved and the PR now conflicts with it, which this pipeline can resolve. */
async function baseMoved(pr: number, ports: StewardPorts, ctx: StageContext): Promise<boolean> {
  if (!ctx.ports.baseMerge) return false;
  const pull = await ports.reader.pull(pr);
  return pull.ok && pull.value.state === "open" && pull.value.conflicts === true;
}

/**
 * Another PR can merge between the steward's last look and this merge. When that causes a conflict,
 * the steward resolves it, once. An approval was for the commit before, so it no longer counts.
 */
export async function runMergeStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const first = await mergeOnce(state, ctx);
  const pr = prNumberFromUrl(state.prUrl);
  const ports = stewardPorts(ctx);
  if (first.ok || !state.stewardDone || pr === null || !ports) return first;
  if (!(await baseMoved(pr, ports, ctx))) return first;
  ctx.emit(`  ${state.baseBranch} moved and PR #${pr} conflicts with it: back to the steward`);
  const fixed = await runStewardStage(state, ctx);
  if (!fixed.ok) return fixed;
  return alsoSpent(await mergeOnce({ ...state, approvedStage: undefined }, ctx), fixed.value);
}

/** Asks the rule and writes its answer down: what to return when the run stops here, else null. */
async function decide(state: PipelineState, pr: number, headSha: string, ctx: StageContext) {
  const verdict = await judgeMerge(state, headSha, ctx);
  const noted = await recordVerdict(pr, headSha, verdict, ctx);
  if (!noted.ok) return fail(`merge: the decision could not be written down (${noted.error.kind})`);
  const questions = verdict.questions ?? [];
  if (!verdict.allowed) {
    const asks = questions.map((q) => `also to look at: ${q}`);
    return waitForPerson(state, pr, headSha, [...verdict.reasons, ...asks], ctx);
  }
  if (questions.length > 0) await listQuestions(state, pr, headSha, questions, ctx);
  return null;
}

/** The comment that lists the word check's questions on a PR that merges anyway (ADR-0077). */
export function questionsComment(headSha: string, questions: readonly string[]): string {
  const inert = (s: string) => s.replace(/[`\r\n]/g, " ").slice(0, 300);
  return [
    "**Merging by itself.** Every check that holds a merge passed. A check that compares the words of the request with the change asks these questions; they do not hold the merge (ADR-0077):",
    "",
    "```text",
    ...questions.slice(0, 10).map((q) => `- ${inert(q)}`),
    "```",
    "",
    `Commit: ${headSha}.`,
    `${STEWARD_MARK} merge-questions -->`,
  ].join("\n");
}

async function listQuestions(
  state: PipelineState,
  pr: number,
  headSha: string,
  questions: readonly string[],
  ctx: StageContext,
): Promise<void> {
  for (const q of questions) ctx.emit(`  To look at later: ${q}`);
  const key = idempotencyKey("pipeline", state.runId, "merge-questions", String(pr), headSha);
  const body = questionsComment(headSha, questions);
  const said = await ctx.ports.githubWriter.commentOnIssue(ctx.fence, key, pr, body);
  if (!said.ok) ctx.emit(`  Could not comment on the PR: ${said.error.message}`);
}

async function mergeOnce(state: PipelineState, ctx: StageContext): Promise<Out> {
  if (ctx.opts.noGithub) return ok({});
  const ports = stewardPorts(ctx);
  const merge = ctx.ports.githubWriter.mergePullRequestSquash;
  if (!ports || !merge) return fail("merge: GitHub merge ports unavailable");
  if (!state.stewardDone) return fail("merge: the steward has not seen this PR green");
  const pr = prNumberFromUrl(state.prUrl);
  if (pr === null) return fail(`merge: no PR number in "${state.prUrl}"`);
  const report = await untilGithubAnswers(ctx, () =>
    inspect(ports, pr, EMPTY_HISTORY, !ctx.opts.ciMode),
  );
  if (!report.ok) return report;
  if (report.value.state === "merged") return ok({ updates: { mergeConfirmed: true } });
  const { decision, headSha } = report.value;
  if (decision.action !== "done") return fail(`merge: PR #${pr} is not green (${decision.reason})`);
  if (state.approvedStage !== "merge") {
    const held = await decide(state, pr, headSha, ctx);
    if (held) return held;
  }
  const key = idempotencyKey("pipeline", state.runId, "merge", String(pr), headSha);
  const merged = await merge.call(ctx.ports.githubWriter, ctx.fence, key, pr, headSha);
  if (!merged.ok) return merged;
  // Success is what GitHub shows afterwards, not what the merge call returned.
  const after = await untilGithubAnswers(ctx, () => ports.reader.pull(pr));
  if (!after.ok || after.value.state !== "merged") {
    return fail(`merge: GitHub does not show PR #${pr} merged after the merge call`);
  }
  ctx.emit(`  ✓ Merged PR #${pr}`);
  return ok({ updates: { mergeConfirmed: true } });
}
