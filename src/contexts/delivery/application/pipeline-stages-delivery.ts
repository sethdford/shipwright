import { err, ok } from "../../../shared/kernel/result";
import { cutDiffNote } from "../domain/cut-diff";
import { classifyQualityFindings } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { auditDiffIntegrity, parseReviewVerdict } from "../domain/proof-receipt";
import { lockedTestConcerns, lockedTestsNote } from "../domain/review-locked-tests";
import { stageModel } from "../domain/stage-settings";
import { addUsage, agentFailed, alsoSpent, type StageUsage } from "../domain/stage-usage";
import { REVIEW_MAX_TURNS } from "../domain/team-planner";
import { runAdversarialRound } from "./pipeline-adversarial";
import { budgetBlock } from "./pipeline-budget-gate";
import { readWholeDiff } from "./pipeline-empty-build";
import { runMonitorStage } from "./pipeline-stage-canary";
import { resolveTeamPlan, type StageResult } from "./pipeline-stage-intake";
import { runMergeStage } from "./pipeline-stage-merge";
import { runDeployStage, runValidateStage } from "./pipeline-stage-postmerge";
import { runPr, runProofStage } from "./pipeline-stage-pr";
import { runStewardStage } from "./pipeline-stage-steward";
import { runTest } from "./pipeline-stage-test";
import { runCoreStage, type StageContext } from "./pipeline-stages";

const REVIEW_TIMEOUT_MS = 600_000;

async function buildReviewData(state: PipelineState, ctx: StageContext): Promise<string> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [stat, diff, files, plan, dod, lock] = await Promise.all([
    ctx.ports.git.diffStat(ctx.repoRoot, state.baseBranch),
    ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
    ctx.ports.git.changedFiles?.(ctx.repoRoot, state.baseBranch) ?? null,
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    ctx.ports.artifacts.read(`${artDir}/dod.md`),
    ctx.ports.artifacts.read(`${artDir}/acceptance-lock.json`),
  ]);
  return [
    `Goal: ${state.goal}`,
    state.issueBody ? `Issue Requirements:\n${state.issueBody}` : "",
    plan.ok ? `Plan:\n${plan.value}` : "",
    dod.ok ? `Definition of Done:\n${dod.value}` : "",
    lockedTestsNote(lock.ok ? lock.value : null),
    `Diff stat:\n${stat}`,
    diff ? `Diff:\n${diff}` : "",
    cutDiffNote(diff ?? "", files ?? []),
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface ReviewerPassSpec {
  readonly prompt: string;
  readonly data: string;
  readonly artifactName: string;
  readonly failPrefix: string;
  readonly model: string;
  readonly effort: "low" | "medium" | "high";
  readonly allowedTools: readonly string[];
  readonly maxTurns: number;
}

/** Why a review blocks, or null when it approves. Fails closed: no explicit VERDICT is no approval. */
function reviewBlocker(report: string, failPrefix: string): string | null {
  const verdict = parseReviewVerdict(report);
  if (!verdict.explicit) {
    return `${failPrefix}: no VERDICT line in the review (${report ? "report had no verdict" : "empty report"})`;
  }
  if (verdict.approved) return null;
  return `${failPrefix}: ${verdict.blockingFindings.join("; ") || verdict.summary}`;
}

async function runReviewerPass(ctx: StageContext, spec: ReviewerPassSpec): Promise<StageResult> {
  const task = await ctx.ports.agent.runTask({
    prompt: spec.prompt,
    data: spec.data,
    cwd: ctx.repoRoot,
    model: spec.model,
    effort: spec.effort,
    allowedTools: [...spec.allowedTools],
    maxTurns: spec.maxTurns,
    maxBudgetUsd: 2,
    timeoutMs: REVIEW_TIMEOUT_MS,
  });
  if (!task.ok) return agentFailed(task.error);
  const report = task.value.summary.trim();
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/${spec.artifactName}`,
    `${report || "(the reviewer produced no report)"}\n`,
  );
  const blocked = reviewBlocker(report, spec.failPrefix);
  const { usage } = task.value;
  return blocked ? err({ kind: "failed", message: blocked, usage }) : ok(addUsage(usage, {}));
}

const SECURITY_PROMPT =
  "Act as a narrow-focus Security Specialist reviewer. Audit ONLY trust boundaries, injection vectors, credential leaks, and auth invariants. Attach concrete proof for any finding. Output `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` and tag blocking issues `[Critical]` or `[Blocking]`.";

const EVALUATOR_PROMPT =
  "Act as an independent skeptical code reviewer. Verify correctness, security, and spec compliance. Output `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` and tag blocking issues with `[Blocking]` or `[Critical]`.";

function makeReviewSpec(
  kind: "security" | "evaluator",
  data: string,
  state: PipelineState,
  ctx: StageContext,
  role?: {
    readonly model: string;
    readonly effort: "low" | "medium" | "high";
    readonly allowedTools: readonly string[];
    readonly maxTurns: number;
  },
): ReviewerPassSpec {
  const isSec = kind === "security";
  return {
    prompt: isSec ? SECURITY_PROMPT : EVALUATOR_PROMPT,
    data,
    artifactName: isSec ? "security-audit.md" : "review.md",
    failPrefix: isSec ? "Security specialist blocked" : "Independent review requested changes",
    model: stageModel(state, "review", ctx.opts.model, role?.model),
    effort: role?.effort ?? "high",
    allowedTools: role?.allowedTools ?? ["Read", "Glob", "Grep"],
    maxTurns: role?.maxTurns ?? REVIEW_MAX_TURNS,
  };
}

async function runReview(state: PipelineState, ctx: StageContext): Promise<StageResult> {
  const team = resolveTeamPlan(state, ctx);
  const evaluator = team.roles.find((r) => r.role === "evaluator");
  const secRole = team.roles.find((r) => r.role === "security-specialist");
  const data = await buildReviewData(state, ctx);
  let spent: StageUsage = {};
  if (secRole) {
    const sec = await runReviewerPass(ctx, makeReviewSpec("security", data, state, ctx, secRole));
    if (!sec.ok) return sec;
    spent = sec.value;
  }
  const evalRes = await runReviewerPass(
    ctx,
    makeReviewSpec("evaluator", data, state, ctx, evaluator),
  );
  const both = alsoSpent(evalRes, spent);
  if (!both.ok) return both;
  const lockedTestConcern = await readLockedTestConcerns(ctx, secRole !== undefined);
  if (lockedTestConcern)
    ctx.emit(`  ⚠ Review questions a locked acceptance test: ${lockedTestConcern}`);
  return ok({ ...both.value, updates: { reviewApproved: true, lockedTestConcern } });
}

/** What the reviewers said about locked tests; the merge stage then waits for a person. */
async function readLockedTestConcerns(ctx: StageContext, security: boolean): Promise<string> {
  const dir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const names = security ? ["security-audit.md", "review.md"] : ["review.md"];
  const reports = await Promise.all(names.map((n) => ctx.ports.artifacts.read(`${dir}/${n}`)));
  return reports.flatMap((r) => (r.ok ? lockedTestConcerns(r.value) : [])).join(" | ");
}

function scoreRiskIfEnabled(state: PipelineState, ctx: StageContext) {
  if (!ctx.ports.intelligence?.scoreMergeRisk) return Promise.resolve(null);
  return ctx.ports.intelligence.scoreMergeRisk({
    repoRoot: ctx.repoRoot,
    baseBranch: state.baseBranch,
    title: state.goal,
    body: state.issueBody,
    ownTestsPass: state.testsPassed,
  });
}

async function writeAuditArtifacts(
  artDir: string,
  ctx: StageContext,
  integrity: ReturnType<typeof auditDiffIntegrity>,
  classified: ReturnType<typeof classifyQualityFindings>,
  risk: Awaited<ReturnType<typeof scoreRiskIfEnabled>>,
  evalMarkdown?: string,
): Promise<void> {
  await Promise.all([
    ctx.ports.artifacts.write(`${artDir}/diff-integrity.json`, JSON.stringify(integrity, null, 2)),
    ctx.ports.artifacts.write(
      `${artDir}/classified-findings.json`,
      JSON.stringify(classified, null, 2),
    ),
    ...(risk
      ? [ctx.ports.artifacts.write(`${artDir}/merge-risk.json`, JSON.stringify(risk, null, 2))]
      : []),
    ...(evalMarkdown
      ? [ctx.ports.artifacts.write(`${artDir}/factory-eval-verdict.md`, `${evalMarkdown}\n`)]
      : []),
  ]);
}

async function runDiffAuditAndQuality(
  stage: "compound_quality" | "audit",
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const diff = await readWholeDiff(state, ctx);
  if (!diff.ok) return diff;
  const [adv, sec, neg, risk, evalGate] = await Promise.all([
    ctx.ports.artifacts.read(`${artDir}/adversarial-review.md`),
    ctx.ports.artifacts.read(`${artDir}/security-audit.log`),
    ctx.ports.artifacts.read(`${artDir}/negative-review.md`),
    scoreRiskIfEnabled(state, ctx),
    ctx.ports.intelligence?.evaluateFactoryGate?.(ctx.repoRoot) ?? Promise.resolve(null),
  ]);
  const integrity = auditDiffIntegrity(diff.value);
  const classified = classifyQualityFindings({
    adversarial: adv.ok ? adv.value : undefined,
    securityAudit: sec.ok ? sec.value : undefined,
    negativeReview: neg.ok ? neg.value : undefined,
  });
  await writeAuditArtifacts(artDir, ctx, integrity, classified, risk, evalGate?.markdown);
  if (!integrity.passed) {
    return err({
      kind: "failed",
      message: `Diff integrity audit blocked: ${integrity.blocking.join("; ")}`,
    });
  }
  if (risk?.verdict === "block") {
    return err({
      kind: "failed",
      message: `Merge verifier blocked (p=${risk.probability.toFixed(2)}): ${risk.drivers.join(", ")}`,
    });
  }
  if (evalGate?.blocking) {
    return err({ kind: "failed", message: `Factory eval gate blocked: ${evalGate.summary}` });
  }
  return stage === "audit" ? ok({}) : runAdversarialRound(state, diff.value, ctx);
}

async function runSpecStage(
  stage: "spec_generation" | "spec_verification",
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  if (stage === "spec_generation") {
    const requirements = state.issueBody ? `## Requirements\n${state.issueBody}\n` : "";
    const spec = `# Acceptance Specification\n\n## Goal\n${state.goal}\n\n${requirements}`;
    await ctx.ports.artifacts.write(`${artDir}/spec.md`, spec);
    return ok({});
  }
  const hasSpec = await ctx.ports.artifacts.exists(`${artDir}/spec.md`);
  if (!hasSpec && !state.testsPassed) {
    return err({
      kind: "failed",
      message: "spec_verification: missing spec.md and no passing tests",
    });
  }
  return ok({});
}

/** Dispatches any pipeline stage to its typed implementation. */
export async function executePipelineStage(
  stage: StageId,
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const blocked = await budgetBlock(stage, ctx);
  if (blocked) return err({ kind: "failed", message: blocked });
  const core = await runCoreStage(stage, state, ctx);
  if (core !== null) return core;
  if (stage === "spec_generation" || stage === "spec_verification") {
    return runSpecStage(stage, state, ctx);
  }
  if (stage === "test") return runTest(state, ctx);
  if (stage === "review") return runReview(state, ctx);
  if (stage === "compound_quality" || stage === "audit") {
    return runDiffAuditAndQuality(stage, state, ctx);
  }
  if (stage === "proof") return runProofStage(state, ctx);
  if (stage === "pr") return runPr(state, ctx);
  if (stage === "steward") return runStewardStage(state, ctx);
  if (stage === "merge") return runMergeStage(state, ctx);
  if (stage === "deploy") return runDeployStage(state, ctx);
  if (stage === "validate") return runValidateStage(state, ctx);
  if (stage === "monitor") return runMonitorStage(state, ctx);
  return err({ kind: "failed", message: `Unsupported pipeline stage: ${String(stage)}` });
}
