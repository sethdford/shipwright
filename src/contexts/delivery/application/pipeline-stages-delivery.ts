import { err, ok } from "../../../shared/kernel/result";
import { classifyQualityFindings } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { auditDiffIntegrity } from "../domain/proof-receipt";
import { runAdversarialRound } from "./pipeline-adversarial";
import { besideAttack } from "./pipeline-attack-early";
import { budgetBlock } from "./pipeline-budget-gate";
import { withEarlyScore } from "./pipeline-early-score";
import { readWholeDiff } from "./pipeline-empty-build";
import { runEngineChecks } from "./pipeline-engines";
import { runStewardAndRecheck } from "./pipeline-recheck";
import { runReview } from "./pipeline-review";
import { runMonitorStage } from "./pipeline-stage-canary";
import type { StageResult } from "./pipeline-stage-intake";
import { runMergeStage } from "./pipeline-stage-merge";
import { runDeployStage, runValidateStage } from "./pipeline-stage-postmerge";
import { runPr, runProofStage } from "./pipeline-stage-pr";
import { runCoreStage, type StageContext } from "./pipeline-stages";
import { runTestAndCloseGaps } from "./pipeline-test-gaps";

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

/** The engines are free and exact, so they come before the round. */
async function tryToBreak(
  state: PipelineState,
  diff: string,
  ctx: StageContext,
): Promise<StageResult> {
  const engines = await runEngineChecks(state, ctx);
  return engines.ok ? runAdversarialRound(state, diff, ctx) : engines;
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
  return stage === "audit" ? ok({}) : tryToBreak(state, diff.value, ctx);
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
  // No money for a stage is no finding about the build, and a new build needs money too.
  if (blocked) return err({ kind: "failed", message: blocked, nothingToRepair: true });
  const core = await runCoreStage(stage, state, ctx);
  if (core !== null) return core;
  if (stage === "spec_generation" || stage === "spec_verification") {
    return runSpecStage(stage, state, ctx);
  }
  if (stage === "test") return runTestAndCloseGaps(state, ctx);
  if (stage === "review") return besideAttack(state, ctx, () => runReview(state, ctx));
  if (stage === "compound_quality" || stage === "audit") {
    return runDiffAuditAndQuality(stage, state, ctx);
  }
  if (stage === "proof") return runProofStage(state, ctx);
  if (stage === "pr") return runPr(state, ctx);
  if (stage === "steward") {
    const steward = () => runStewardAndRecheck(state, ctx, executePipelineStage);
    return withEarlyScore(state, ctx, steward);
  }
  if (stage === "merge") return runMergeStage(state, ctx);
  if (stage === "deploy") return runDeployStage(state, ctx);
  if (stage === "validate") return runValidateStage(state, ctx);
  if (stage === "monitor") return runMonitorStage(state, ctx);
  return err({ kind: "failed", message: `Unsupported pipeline stage: ${String(stage)}` });
}
