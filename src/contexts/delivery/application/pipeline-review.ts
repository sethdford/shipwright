/** The review stage: each specialist that the team has, then the independent reviewer (F2). */
import { err, ok, type Result } from "../../../shared/kernel/result";
import { ASKED_FOR_RULE } from "../domain/asked-for";
import { cutDiffNote } from "../domain/cut-diff";
import { renderPersonNotes } from "../domain/person-notes";
import type { PipelineState } from "../domain/pipeline-types";
import { EVIDENCE_RULE } from "../domain/review-evidence";
import { lockedTestConcerns, lockedTestGaps, lockedTestsNote } from "../domain/review-locked-tests";
import { stageModel } from "../domain/stage-settings";
import { addUsage, alsoSpent, type StageFailure, type StageUsage } from "../domain/stage-usage";
import { type AgentRoleName, REVIEW_MAX_TURNS, type TeamPlan } from "../domain/team-planner";
import { refuseUnaskedOnce } from "./pipeline-asked-for";
import { loadEvidenceMap } from "./pipeline-evidence";
import { closeNamedGaps } from "./pipeline-review-gaps";
import { type ReviewerPassSpec, runReviewerPass } from "./pipeline-reviewer-pass";
import { resolveTeamPlan, type StageContext, type StageResult } from "./pipeline-stage-intake";
import { runTest } from "./pipeline-stage-test";

async function buildReviewData(state: PipelineState, ctx: StageContext): Promise<string> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [stat, diff, files, plan, dod, lock, evidence] = await Promise.all([
    ctx.ports.git.diffStat(ctx.repoRoot, state.baseBranch),
    ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
    ctx.ports.git.changedFiles?.(ctx.repoRoot, state.baseBranch) ?? null,
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    ctx.ports.artifacts.read(`${artDir}/dod.md`),
    ctx.ports.artifacts.read(`${artDir}/acceptance-lock.json`),
    loadEvidenceMap(state, ctx),
  ]);
  return [
    `Goal: ${state.goal}`,
    state.issueBody ? `Issue Requirements:\n${state.issueBody}` : "",
    renderPersonNotes(state.personNotes ?? []),
    plan.ok ? `Plan:\n${plan.value}` : "",
    dod.ok ? `Definition of Done:\n${dod.value}` : "",
    lockedTestsNote(lock.ok ? lock.value : null),
    evidence,
    `Diff stat:\n${stat}`,
    diff ? `Diff:\n${diff}` : "",
    cutDiffNote(diff ?? "", files ?? []),
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface Reviewer {
  readonly role: AgentRoleName;
  readonly prompt: string;
  readonly artifactName: string;
  readonly failPrefix: string;
}

const VERDICT_RULE = "Output `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` and tag blocking";

/** A specialist reviews only when the team has one. */
const SPECIALISTS: readonly Reviewer[] = [
  {
    role: "security-specialist",
    prompt: `Act as a narrow-focus Security Specialist reviewer. Audit ONLY trust boundaries, injection vectors, credential leaks, and auth invariants. Attach concrete proof for any finding. ${VERDICT_RULE} issues \`[Critical]\` or \`[Blocking]\`.`,
    artifactName: "security-audit.md",
    failPrefix: "Security specialist blocked",
  },
  {
    role: "test-specialist",
    prompt: `Act as a narrow-focus Test Specialist reviewer. Check ONLY whether the tests in the diff would fail if the change were wrong: requirements without a test, edge cases of the changed code that no test reaches, and tests that assert nothing. Name the missing case and the input that shows it. A gap blocks only when a requirement or a likely failure goes unnoticed. ${VERDICT_RULE} issues \`[Critical]\` or \`[Blocking]\`.`,
    artifactName: "test-audit.md",
    failPrefix: "Test specialist blocked",
  },
];

/** Reviews every change, whatever the team. */
const EVALUATOR: Reviewer = {
  role: "evaluator",
  prompt: `Act as an independent skeptical code reviewer. Verify correctness, security, and spec compliance. ${VERDICT_RULE} issues with \`[Blocking]\` or \`[Critical]\`.\n${ASKED_FOR_RULE}\n`,
  artifactName: "review.md",
  failPrefix: "Independent review requested changes",
};

/** Reads only what it is sent, which is all that a model without tools can do. */
const SECOND_REVIEWER: Reviewer = {
  role: "evaluator",
  prompt: `Act as an independent skeptical code reviewer of a change that another model wrote and reviewed. Look for what they may both have missed: wrong behaviour, security holes, lost error handling, and tests that prove nothing. You see only the text below and cannot open files, so never block because something is not shown. ${VERDICT_RULE} issues with \`[Blocking]\` or \`[Critical]\`, each with the lines and the input that show the fault.`,
  artifactName: "second-review.md",
  failPrefix: "The second reviewer requested changes",
};

function specOf(
  reviewer: Reviewer,
  data: string,
  team: TeamPlan,
  state: PipelineState,
  ctx: StageContext,
): ReviewerPassSpec {
  const role = team.roles.find((r) => r.role === reviewer.role);
  return {
    prompt: `${reviewer.prompt} ${EVIDENCE_RULE}`,
    data,
    memoryRef: state.baseBranch,
    artifactName: reviewer.artifactName,
    failPrefix: reviewer.failPrefix,
    model: stageModel(state, "review", ctx.opts.model, role?.model),
    effort: role?.effort ?? "high",
    allowedTools: role?.allowedTools ?? ["Read", "Glob", "Grep"],
    maxTurns: role?.maxTurns ?? REVIEW_MAX_TURNS,
  };
}

interface Reviewed {
  readonly usage: StageUsage;
  /** Findings that a locked test is wrong: a person decides. */
  readonly wrong: readonly string[];
  /** Findings that the locked tests leave something unchecked: a test writer can close them. */
  readonly gaps: readonly string[];
  /** What the change does and nobody asked for, after the engineer was told once: a person decides. */
  readonly unasked: string;
}

/** Every reviewer looks at the change as it is now; the first one that refuses it ends the review. */
async function reviewOnce(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<Reviewed, StageFailure>> {
  const team = resolveTeamPlan(state, ctx);
  const onTeam = SPECIALISTS.filter((s) => team.roles.some((r) => r.role === s.role));
  const reviewers = [...onTeam, EVALUATOR];
  const data = await buildReviewData(state, ctx);
  let spent: StageUsage = {};
  for (const reviewer of reviewers) {
    const pass = await runReviewerPass(ctx, specOf(reviewer, data, team, state, ctx));
    const soFar = alsoSpent(pass, spent);
    if (!soFar.ok) return soFar;
    spent = soFar.value;
  }
  const second = alsoSpent(await askSecondReviewer(data, state, ctx), spent);
  if (!second.ok) return second;
  const unasked = await refuseUnaskedOnce(state, ctx);
  if (!unasked.ok) return err({ ...unasked.error, usage: second.value });
  const asked = ctx.ports.secondReviewer ? [...reviewers, SECOND_REVIEWER] : reviewers;
  const reports = await readReports(ctx, asked);
  return ok({
    usage: addUsage(second.value, {}),
    wrong: reports.flatMap(lockedTestConcerns),
    gaps: reports.flatMap(lockedTestGaps),
    unasked: unasked.value,
  });
}

/** An approved change. What is still said against its locked tests is kept for the merge stage. */
function approved(r: Reviewed, tested: Partial<PipelineState>, ctx: StageContext): StageResult {
  const lockedTestConcern = [...r.wrong, ...r.gaps].join(" | ");
  if (lockedTestConcern)
    ctx.emit(`  \u26a0 Review questions a locked acceptance test: ${lockedTestConcern}`);
  const said = { lockedTestConcern, unaskedChange: r.unasked };
  return ok({ ...r.usage, updates: { ...tested, reviewApproved: true, ...said } });
}

/**
 * Reviews the change. When only gaps in the locked tests are named, a test writer gets one round, and what
 * it added is tested and reviewed like the rest of the change (ADR-0085).
 */
export async function runReview(state: PipelineState, ctx: StageContext): Promise<StageResult> {
  const first = await reviewOnce(state, ctx);
  if (!first.ok) return first;
  // A person has to look at a wrong test anyway, so a round would gain nothing.
  const gaps = first.value.wrong.length > 0 ? [] : first.value.gaps;
  const { landed, usage } = await closeNamedGaps(state, gaps, ctx);
  if (!landed) return alsoSpent(approved(first.value, {}, ctx), usage);
  const spent = addUsage(first.value.usage, usage);
  const tested = await runTest(state, ctx);
  if (!tested.ok) return alsoSpent(tested, spent);
  ctx.emit("  New tests were added, so the change is reviewed again");
  const again = await reviewOnce(state, ctx);
  if (!again.ok) return alsoSpent(again, spent);
  return alsoSpent(approved(again.value, tested.value.updates ?? {}, ctx), spent);
}

/** Asked last, about a change that Claude's reviewers already accept. */
async function askSecondReviewer(
  data: string,
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const second = ctx.ports.secondReviewer;
  if (!second) return ok({});
  const pass = await runReviewerPass(ctx, {
    ...SECOND_REVIEWER,
    prompt: `${SECOND_REVIEWER.prompt} ${EVIDENCE_RULE}`,
    ...{ agent: second.agent, model: second.model, data, memoryRef: state.baseBranch },
    ...{ effort: "high", allowedTools: [], maxTurns: 1 },
  });
  if (pass.ok) ctx.emit(`  ✓ Second review by ${second.model}: approved`);
  if (pass.ok || second.required || !pass.error.nothingToRepair) return pass;
  ctx.emit(`  ⚠ No second review by ${second.model}, going on without it: ${pass.error.message}`);
  return ok(pass.error.usage ?? {});
}

async function readReports(ctx: StageContext, reviewers: readonly Reviewer[]): Promise<string[]> {
  const dir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const reports = await Promise.all(
    reviewers.map((r) => ctx.ports.artifacts.read(`${dir}/${r.artifactName}`)),
  );
  return reports.flatMap((r) => (r.ok ? [r.value] : []));
}
