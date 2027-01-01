import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import {
  auditDiffIntegrity,
  type ProofReceipt,
  parseReviewVerdict,
  renderPrBodyWithProof,
} from "../domain/proof-receipt";
import { branchRejectedReason } from "../domain/push-rejection";
import { askedForNote } from "./pipeline-asked-for";
import { makeProofReceipt } from "./pipeline-proof-receipt";
import { resolveTeamPlan, type StageContext, type StageOutcome } from "./pipeline-stage-intake";
import { evaluatePipelinePcc, loadPccArtifacts, reportForCommit } from "./pipeline-stage-pcc";
import { parseFormalProofArtifact } from "./pipeline-stage-v6";
import { parseMergeRiskJson, writeFrontierStageArtifacts } from "./pipeline-stage-v12";

const splitCsv = (raw: string): string[] =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export async function runProofStage(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  if (!ctx.ports.proof) {
    ctx.emit("  Proof: adapter disabled (SHIPWRIGHT_PROOF not active)");
    return ok({ updates: { appProofStatus: "skipped" } });
  }
  const label = state.issueNumber ? `issue-${state.issueNumber}` : state.runId;
  const res = await ctx.ports.proof.runAppProof(ctx.repoRoot, state.baseBranch, label);
  if (!res.ok) return res;
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  if (res.value.section) {
    await ctx.ports.artifacts.write(`${artDir}/proof-section.md`, `${res.value.section}\n`);
  }
  if (res.value.blocked) {
    return err({
      kind: "failed",
      message: `App proof failed (${res.value.status}): ${res.value.failures.join("; ")}`,
    });
  }
  return ok({ updates: { appProofStatus: res.value.status } });
}

async function loadPrContext(state: PipelineState, ctx: StageContext) {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const read = (p: string) => ctx.ports.artifacts.read(p);
  const { git } = ctx.ports;
  const headRes = await git.headSha(ctx.repoRoot);
  const commitSha = headRes.ok ? headRes.value : "";
  const [diff, changedFiles, pccArtifacts] = await Promise.all([
    git.diffText ? git.diffText(ctx.repoRoot, state.baseBranch) : "",
    git.changedFiles ? git.changedFiles(ctx.repoRoot, state.baseBranch) : undefined,
    loadPccArtifacts(artDir, commitSha, read),
  ]);
  const [planRes, reviewRes, proofRes, testRes, riskRes, formalRes] = await Promise.all([
    read(`${artDir}/plan.md`),
    read(`${artDir}/review.md`),
    read(`${artDir}/proof-section.md`),
    read(`${artDir}/test-results.log`),
    read(`${artDir}/merge-risk.json`),
    read(`${artDir}/formal-proof.json`),
  ]);
  return {
    artDir,
    commitSha,
    diff,
    changedFiles,
    planRes,
    reviewRes,
    proofRes,
    testRes,
    riskRes,
    formalRes,
    pccArtifacts,
  };
}

interface ReceiptArtifacts {
  readonly blueprintMd: string;
  readonly pccSummary: string;
  readonly blockReason?: string;
}

async function writePccArtifacts(
  l: Awaited<ReturnType<typeof loadPrContext>>,
  commitSha: string,
  receipt: ProofReceipt,
  ctx: StageContext,
) {
  const write = (p: string, c: string) => ctx.ports.artifacts.write(p, c);
  const pcc = evaluatePipelinePcc({ commitSha, diff: l.diff, receipt, artifacts: l.pccArtifacts });
  await write(`${l.artDir}/pcc-bundle.json`, JSON.stringify(pcc.bundle, null, 2));
  await write(
    `${l.artDir}/pcc-report.json`,
    JSON.stringify({ ...pcc.report, evidence: pcc.evidence }, null, 2),
  );
  ctx.emit(`  PCC: ${pcc.summary}`);
  if (pcc.blueprintMarkdown) {
    await write(`${l.artDir}/review-blueprint.md`, `${pcc.blueprintMarkdown}\n`);
  }
  return pcc;
}

/** The run history says that this commit has a sealed receipt. */
async function noteSeal(commit: string, ctx: StageContext): Promise<void> {
  const at = new Date(ctx.ports.now()).toISOString();
  const data = { commit, by: "pipeline" };
  await ctx.ports.durability.journal.append(ctx.fence, { type: "trust.attested", at, data });
}

async function writeReceiptArtifacts(
  l: Awaited<ReturnType<typeof loadPrContext>>,
  state: PipelineState,
  commitSha: string,
  receipt: ProofReceipt,
  ctx: StageContext,
): Promise<ReceiptArtifacts> {
  const write = (p: string, c: string) => ctx.ports.artifacts.write(p, c);
  await write(`${l.artDir}/proof-receipt.json`, JSON.stringify(receipt, null, 2));
  const pcc = await writePccArtifacts(l, commitSha, receipt, ctx);
  const v12 = await writeFrontierStageArtifacts(
    {
      artDir: l.artDir,
      runId: receipt.runId,
      commitSha,
      goal: state.goal,
      issueBody: state.issueBody,
      planMd: l.planRes.ok ? (l.planRes.value ?? "") : "",
      diff: l.diff,
      authoritativePaths: l.changedFiles,
      testsPassed: state.testsPassed,
      receipt,
      evidence: pcc.evidence,
      receiptKeys: ctx.ports.receiptKeys,
    },
    write,
    ctx.emit,
  );
  if (ctx.ports.receiptKeys && receipt.digests?.receiptSha256) await noteSeal(commitSha, ctx);
  const rejected = pcc.evidence.contradicted.length > 0;
  const blockReason =
    v12.blockReason ?? (rejected ? `Proof-carrying change BLOCKED: ${pcc.summary}` : undefined);
  return {
    blueprintMd: pcc.blueprintMarkdown ?? "",
    pccSummary: pcc.summary,
    ...(blockReason ? { blockReason } : {}),
  };
}

const diffBlockReason = (r: ProofReceipt): string | undefined =>
  r.verification.diffAuditPassed
    ? undefined
    : `Diff audit blocked PR: ${r.verification.diffBlocking.join("; ") || "integrity check failed"}`;

async function buildReceiptAndPrBody(
  state: PipelineState,
  branch: string,
  ctx: StageContext,
): Promise<{ readonly body: string; readonly blockReason?: string }> {
  const l = await loadPrContext(state, ctx);
  const team = resolveTeamPlan(state, ctx);
  const verdict = l.reviewRes.ok ? parseReviewVerdict(l.reviewRes.value) : null;
  const { commitSha } = l;
  const formalRaw = l.formalRes.ok ? reportForCommit(l.formalRes.value, commitSha) : undefined;
  const receipt = makeProofReceipt({
    state,
    branch,
    commitSha,
    diff: l.diff,
    testLog: l.testRes.ok ? l.testRes.value : "",
    team,
    integrity: auditDiffIntegrity(l.diff),
    reviewApproved: state.reviewApproved || verdict?.approved === true,
    mergeRisk: l.riskRes.ok ? parseMergeRiskJson(l.riskRes.value) : undefined,
    formalProof: formalRaw ? parseFormalProofArtifact(formalRaw) : undefined,
    ctx,
  });
  const art = await writeReceiptArtifacts(l, state, commitSha, receipt, ctx);
  const planSummary = l.planRes.ok ? l.planRes.value.split("\n").slice(0, 12).join("\n") : "";
  const body = renderPrBodyWithProof({
    goal: state.goal,
    issueNumber: state.issueNumber,
    planSummary,
    teamPlan: team,
    receipt,
    reviewSummary: verdict?.summary ?? "Review completed.",
    appProofSection: l.proofRes.ok ? l.proofRes.value : "",
    askedForSection: l.reviewRes.ok ? await askedForNote(state, ctx) : "",
  });
  const withPcc = `${body}\n\n**Proof-carrying change:** ${art.pccSummary}`;
  const fullBody = art.blueprintMd ? `${withPcc}\n\n${art.blueprintMd}\n` : withPcc;
  const blockReason = art.blockReason ?? diffBlockReason(receipt);
  return blockReason ? { body: fullBody, blockReason } : { body: fullBody };
}

/** Writes and seals a receipt for the commit as it is now. Returns why the change is blocked, if it is. */
export async function writeReceipt(
  state: PipelineState,
  ctx: StageContext,
): Promise<string | undefined> {
  const cur = await ctx.ports.git.currentBranch(ctx.repoRoot);
  const branch = state.branch || (cur.ok ? cur.value : "main");
  return (await buildReceiptAndPrBody(state, branch, ctx)).blockReason;
}

/** Keyed by commit: a resumed run whose branch moved on since the first push has to push again. */
async function pushRunBranch(runId: string, branch: string, ctx: StageContext) {
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!head.ok) return head;
  const key = idempotencyKey("pipeline", runId, "push", branch, head.value);
  const pushed = await ctx.ports.githubWriter.pushBranch(ctx.fence, key, ctx.repoRoot, branch);
  return pushed.ok ? pushed : err(branchRejectedReason(branch, pushed.error) ?? pushed.error);
}

export async function runPr(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  let curr = state;
  if (ctx.ports.proof && state.appProofStatus === "skipped") {
    const p = await runProofStage(state, ctx);
    if (!p.ok) return p;
    if (p.value.updates) curr = { ...curr, ...p.value.updates };
  }
  const cur = await ctx.ports.git.currentBranch(ctx.repoRoot);
  const branch = curr.branch || (cur.ok ? cur.value : "main");
  const { body, blockReason } = await buildReceiptAndPrBody(curr, branch, ctx);
  if (blockReason) return err({ kind: "failed", message: blockReason });
  if (ctx.opts.noGithub) {
    ctx.emit("  GitHub disabled (--no-github) — proof receipt written, skipping PR creation");
    return ok({ updates: { appProofStatus: curr.appProofStatus } });
  }
  const pushed = await pushRunBranch(curr.runId, branch, ctx);
  if (!pushed.ok) return pushed;
  const prKey = idempotencyKey("pipeline", curr.runId, "pr", branch);
  const created = await ctx.ports.githubWriter.createPullRequest(ctx.fence, prKey, {
    title: curr.issueNumber ? `${curr.goal} (#${curr.issueNumber})` : curr.goal,
    body,
    base: curr.baseBranch,
    head: branch,
    labels: ctx.opts.labels ? splitCsv(ctx.opts.labels) : [...curr.issueLabels],
    reviewers: ctx.opts.reviewers ? splitCsv(ctx.opts.reviewers) : [],
  });
  if (!created.ok) return created;
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/pr-url.txt`,
    `${created.value.url}\n`,
  );
  // The receipt is new, so what held an earlier commit no longer counts.
  const { appProofStatus } = curr;
  return ok({ updates: { prUrl: created.value.url, appProofStatus, notRechecked: "" } });
}
