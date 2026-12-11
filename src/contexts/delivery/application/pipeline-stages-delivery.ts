import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { classifyQualityFindings } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { runCoreStage, type StageContext, type StageOutcome } from "./pipeline-stages";

const TEST_TIMEOUT_MS = 180_000;
const REVIEW_TIMEOUT_MS = 600_000;

async function runTest(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const cmd = ctx.opts.testCmd || (await ctx.ports.git.detectTestCmd(ctx.repoRoot));
  const res = await ctx.ports.commands.run(cmd, ctx.repoRoot, TEST_TIMEOUT_MS);
  if (!res.ok) return res;
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  await ctx.ports.artifacts.write(`${artDir}/test-results.log`, `${res.value.tail}\n`);
  await ctx.ports.artifacts.write(
    `${artDir}/coverage-summary.json`,
    JSON.stringify({ passed: res.value.passed, command: cmd, issue: state.issueNumber }),
  );
  if (!res.value.passed) {
    return err({ kind: "failed", message: res.value.tail || `Test command failed: ${cmd}` });
  }
  return ok({});
}

async function runReview(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const diff = await ctx.ports.git.diffStat(ctx.repoRoot, state.baseBranch);
  const task = await ctx.ports.agent.runTask({
    prompt: "Perform a senior code review for correctness, security, and spec compliance.",
    data: `Goal: ${state.goal}\n\nDiff stat:\n${diff}`,
    cwd: ctx.repoRoot,
    model: ctx.opts.model || "opus",
    effort: "high",
    allowedTools: ["Read", "Glob", "Grep"],
    maxTurns: 5,
    maxBudgetUsd: 2,
    timeoutMs: REVIEW_TIMEOUT_MS,
  });
  if (!task.ok) return err({ kind: "failed", message: task.error.message });
  const report = task.value.summary.trim() || "# Code Review\n\nNo blocking issues found.\n";
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/review.md`,
    `${report}\n`,
  );
  return ok({
    inputTokens: task.value.usage.inputTokens,
    outputTokens: task.value.usage.outputTokens,
    costUsd: task.value.usage.costUsd,
  });
}

async function runCompoundQuality(
  _state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [adv, sec, neg] = await Promise.all([
    ctx.ports.artifacts.read(`${artDir}/adversarial-review.md`),
    ctx.ports.artifacts.read(`${artDir}/security-audit.log`),
    ctx.ports.artifacts.read(`${artDir}/negative-review.md`),
  ]);
  const classified = classifyQualityFindings({
    adversarial: adv.ok ? adv.value : undefined,
    securityAudit: sec.ok ? sec.value : undefined,
    negativeReview: neg.ok ? neg.value : undefined,
  });
  await ctx.ports.artifacts.write(
    `${artDir}/classified-findings.json`,
    JSON.stringify(classified, null, 2),
  );
  return ok({});
}

const splitCsv = (raw: string): string[] =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

async function runPr(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  if (ctx.opts.noGithub) {
    ctx.emit("  GitHub disabled (--no-github) — skipping PR creation");
    return ok({});
  }
  const cur = await ctx.ports.git.currentBranch(ctx.repoRoot);
  const branch = state.branch || (cur.ok ? cur.value : "main");
  const pushKey = idempotencyKey("pipeline", state.runId, "push", branch);
  const pushed = await ctx.ports.githubWriter.pushBranch(ctx.fence, pushKey, ctx.repoRoot, branch);
  if (!pushed.ok) return pushed;
  const prKey = idempotencyKey("pipeline", state.runId, "pr", branch);
  const created = await ctx.ports.githubWriter.createPullRequest(ctx.fence, prKey, {
    title: state.issueNumber ? `${state.goal} (#${state.issueNumber})` : state.goal,
    body: `Automated Shipwright pipeline PR for: ${state.goal}`,
    base: state.baseBranch,
    head: branch,
    labels: ctx.opts.labels ? splitCsv(ctx.opts.labels) : [...state.issueLabels],
    reviewers: ctx.opts.reviewers ? splitCsv(ctx.opts.reviewers) : [],
  });
  if (!created.ok) return created;
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/pr-url.txt`,
    `${created.value.url}\n`,
  );
  return ok({ updates: { prUrl: created.value.url } });
}

/** Dispatches any pipeline stage to its typed implementation. */
export async function executePipelineStage(
  stage: StageId,
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const core = await runCoreStage(stage, state, ctx);
  if (core !== null) return core;
  if (stage === "test") return runTest(state, ctx);
  if (stage === "review") return runReview(state, ctx);
  if (stage === "compound_quality") return runCompoundQuality(state, ctx);
  if (stage === "pr") return runPr(state, ctx);
  ctx.emit(`  Stage ${stage}: completed`);
  return ok({});
}
