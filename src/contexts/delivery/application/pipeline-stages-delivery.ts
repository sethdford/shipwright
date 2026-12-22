import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { classifyQualityFindings } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { auditDiffIntegrity, parseReviewVerdict } from "../domain/proof-receipt";
import { budgetBlock } from "./pipeline-budget-gate";
import { readWholeDiff } from "./pipeline-empty-build";
import { runAcceptanceGate } from "./pipeline-stage-acceptance";
import { resolveTeamPlan } from "./pipeline-stage-intake";
import { runMergeStage } from "./pipeline-stage-merge";
import { runDeployStage, runMonitorStage, runValidateStage } from "./pipeline-stage-postmerge";
import { runPr, runProofStage } from "./pipeline-stage-pr";
import { runStewardStage } from "./pipeline-stage-steward";
import {
  resolvePipelineTestCmd,
  runCoreStage,
  type StageContext,
  type StageOutcome,
} from "./pipeline-stages";

// 30 min: real suites (this repo's bash suites take ~6 min) never fit the old 3 min.
const TEST_TIMEOUT_MS = 1_800_000;
const REVIEW_TIMEOUT_MS = 600_000;

async function runTest(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const cmd = await resolvePipelineTestCmd(state, ctx);
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  if (!cmd.trim()) {
    const msg = "No test command configured or detected — refusing false-positive test pass";
    await ctx.ports.artifacts.write(`${artDir}/test-results.log`, `${msg}\n`);
    return err({ kind: "failed", message: msg });
  }
  const locked = await runAcceptanceGate(state, ctx);
  if (!locked.ok) {
    await ctx.ports.artifacts.write(`${artDir}/test-results.log`, `${locked.error.message}\n`);
    return locked;
  }
  const res = await ctx.ports.commands.run(cmd, ctx.repoRoot, TEST_TIMEOUT_MS);
  if (!res.ok) return res;
  await ctx.ports.artifacts.write(`${artDir}/test-results.log`, `${res.value.tail}\n`);
  await ctx.ports.artifacts.write(
    `${artDir}/coverage-summary.json`,
    JSON.stringify({ passed: res.value.passed, command: cmd, issue: state.issueNumber }),
  );
  if (!res.value.passed) {
    return err({ kind: "failed", message: res.value.tail || `Test command failed: ${cmd}` });
  }
  return ok({ updates: { lastTestCommand: cmd, testsPassed: true } });
}

async function buildReviewData(state: PipelineState, ctx: StageContext): Promise<string> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [stat, diff, plan, dod] = await Promise.all([
    ctx.ports.git.diffStat(ctx.repoRoot, state.baseBranch),
    ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    ctx.ports.artifacts.read(`${artDir}/dod.md`),
  ]);
  return [
    `Goal: ${state.goal}`,
    state.issueBody ? `Issue Requirements:\n${state.issueBody}` : "",
    plan.ok ? `Plan:\n${plan.value}` : "",
    dod.ok ? `Definition of Done:\n${dod.value}` : "",
    `Diff stat:\n${stat}`,
    diff ? `Diff:\n${diff}` : "",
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

async function runReviewerPass(
  ctx: StageContext,
  spec: ReviewerPassSpec,
): Promise<Result<StageOutcome, AdapterError>> {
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
  if (!task.ok) return err({ kind: "failed", message: task.error.message });
  const report = task.value.summary.trim();
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/${spec.artifactName}`,
    `${report || "(the reviewer produced no report)"}\n`,
  );
  const blocked = reviewBlocker(report, spec.failPrefix);
  if (blocked) return err({ kind: "failed", message: blocked });
  return ok({
    inputTokens: task.value.usage.inputTokens,
    outputTokens: task.value.usage.outputTokens,
    costUsd: task.value.usage.costUsd,
  });
}

const SECURITY_PROMPT =
  "Act as a narrow-focus Security Specialist reviewer. Audit ONLY trust boundaries, injection vectors, credential leaks, and auth invariants. Attach concrete proof for any finding. Output `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` and tag blocking issues `[Critical]` or `[Blocking]`.";

const EVALUATOR_PROMPT =
  "Act as an independent skeptical code reviewer. Verify correctness, security, and spec compliance. Output `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` and tag blocking issues with `[Blocking]` or `[Critical]`.";

function makeReviewSpec(
  kind: "security" | "evaluator",
  data: string,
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
    model: ctx.opts.model || role?.model || "opus",
    effort: role?.effort ?? "high",
    allowedTools: role?.allowedTools ?? ["Read", "Glob", "Grep"],
    maxTurns: role?.maxTurns ?? 6,
  };
}

async function runReview(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const team = resolveTeamPlan(state, ctx);
  const evaluator = team.roles.find((r) => r.role === "evaluator");
  const secRole = team.roles.find((r) => r.role === "security-specialist");
  const data = await buildReviewData(state, ctx);
  let extra: StageOutcome = {};
  if (secRole) {
    const sec = await runReviewerPass(ctx, makeReviewSpec("security", data, ctx, secRole));
    if (!sec.ok) return sec;
    extra = sec.value;
  }
  const evalRes = await runReviewerPass(ctx, makeReviewSpec("evaluator", data, ctx, evaluator));
  if (!evalRes.ok) return evalRes;
  return ok({
    updates: { reviewApproved: true },
    inputTokens: (extra.inputTokens ?? 0) + (evalRes.value.inputTokens ?? 0),
    outputTokens: (extra.outputTokens ?? 0) + (evalRes.value.outputTokens ?? 0),
    costUsd: (extra.costUsd ?? 0) + (evalRes.value.costUsd ?? 0),
  });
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
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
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
  return ok({});
}

async function runSpecStage(
  stage: "spec_generation" | "spec_verification",
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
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
): Promise<Result<StageOutcome, AdapterError>> {
  const blocked = await budgetBlock(stage, ctx);
  if (blocked) return err({ kind: "failed", message: blocked });
  const core = await runCoreStage(stage, state, ctx);
  if (core !== null) return core;
  if (stage === "spec_generation" || stage === "spec_verification") {
    return runSpecStage(stage, state, ctx);
  }
  if (stage === "test") return runTest(state, ctx);
  if (stage === "review") return runReview(state, ctx);
  if (stage === "compound_quality" || stage === "audit") return runDiffAuditAndQuality(state, ctx);
  if (stage === "proof") return runProofStage(state, ctx);
  if (stage === "pr") return runPr(state, ctx);
  if (stage === "steward") return runStewardStage(state, ctx);
  if (stage === "merge") return runMergeStage(state, ctx);
  if (stage === "deploy") return runDeployStage(state, ctx);
  if (stage === "validate") return runValidateStage(state, ctx);
  if (stage === "monitor") return runMonitorStage(state, ctx);
  return err({ kind: "failed", message: `Unsupported pipeline stage: ${String(stage)}` });
}
