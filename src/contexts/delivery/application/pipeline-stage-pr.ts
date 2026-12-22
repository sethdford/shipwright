import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { buildTranscriptMerkleTree, type TranscriptLeaf } from "../domain/merge-train";
import type { PipelineState } from "../domain/pipeline-types";
import {
  auditDiffIntegrity,
  type ProofMergeRisk,
  type ProofReceipt,
  parseReviewVerdict,
  renderPrBodyWithProof,
} from "../domain/proof-receipt";
import type { planTeam } from "../domain/team-planner";
import { resolveTeamPlan, type StageContext, type StageOutcome } from "./pipeline-stage-intake";
import { evaluatePipelinePcc, loadPccArtifacts } from "./pipeline-stage-pcc";
import { evaluatePipelineV6Governance, parseFormalProofArtifact } from "./pipeline-stage-v6";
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

function buildPipelineMerkle(
  state: PipelineState,
  team: ReturnType<typeof planTeam>,
  commitSha: string,
  nowIso: string,
): ProofReceipt["transcriptMerkle"] {
  const entries = Object.entries(state.stages);
  const models = team.roles.map((r) => r.model).filter(Boolean);
  const primaryModel = models[0] ?? "claude";
  const leaves: TranscriptLeaf[] = (entries.length > 0 ? entries : [["pr", "complete"]]).map(
    ([stage, status], idx) => ({
      seq: idx + 1,
      actor: team.roles[idx % Math.max(1, team.roles.length)]?.role ?? "builder",
      modelFamily: models[idx % Math.max(1, models.length)] ?? primaryModel,
      tool: `stage:${stage}`,
      target: state.issueNumber ? `issue-${state.issueNumber}` : state.runId,
      digest: `${status}:${commitSha.slice(0, 12) || "head"}`,
      timestamp: nowIso,
    }),
  );
  const tree = buildTranscriptMerkleTree(leaves);
  return { root: tree.root, leafCount: tree.leafCount, modelFamilies: tree.modelFamilies };
}

function attachDigests(
  base: ProofReceipt,
  diff: string,
  testLog: string,
  sha?: (text: string) => string,
): ProofReceipt {
  if (!sha) return base;
  const patchSha256 = sha(diff);
  const testOutputSha256 = sha(testLog);
  const receiptSha256 = sha(JSON.stringify({ ...base, patchSha256, testOutputSha256 }));
  return { ...base, digests: { patchSha256, testOutputSha256, receiptSha256 } };
}

interface ReceiptInputs {
  readonly state: PipelineState;
  readonly branch: string;
  readonly commitSha: string;
  readonly diff: string;
  readonly testLog: string;
  readonly team: ReturnType<typeof planTeam>;
  readonly integrity: ReturnType<typeof auditDiffIntegrity>;
  readonly reviewApproved: boolean;
  readonly mergeRisk?: ProofMergeRisk;
  readonly formalProof?: ProofReceipt["formalProof"];
  readonly ctx: StageContext;
}

function buildReceiptV6(input: ReceiptInputs) {
  return evaluatePipelineV6Governance({
    diff: input.diff,
    goal: input.state.goal,
    formalProof: input.formalProof,
    hasDigests: Boolean(input.ctx.ports.intelligence?.sha256),
    appProofPassed: input.state.appProofStatus === "pass",
    testsPassed: input.state.testsPassed,
    diffAuditPassed: input.integrity.passed,
  });
}

function makeProofReceipt(input: ReceiptInputs): ProofReceipt {
  const { state, team, integrity, ctx } = input;
  const generatedAt = new Date(ctx.ports.now()).toISOString();
  const v6Governance = buildReceiptV6(input);
  const base: ProofReceipt = {
    schema: 1,
    runId: state.runId,
    issueNumber: state.issueNumber,
    branch: input.branch,
    baseBranch: state.baseBranch,
    commitSha: input.commitSha,
    generatedAt,
    sizing: {
      tier: team.tier,
      topology: state.teamTopology || team.topology,
      roles: team.roles.map((r) => r.role),
      attempts: team.attempts,
    },
    verification: {
      testCommand: state.lastTestCommand || ctx.opts.testCmd,
      testsPassed: state.testsPassed,
      diffAuditPassed: integrity.passed && v6Governance.refineActClean,
      diffBlocking: [...integrity.blocking, ...v6Governance.refineActViolations],
      reviewApproved: input.reviewApproved,
      appProofStatus: state.appProofStatus,
    },
    ...(input.mergeRisk ? { mergeRisk: input.mergeRisk } : {}),
    ...(input.formalProof ? { formalProof: input.formalProof } : {}),
    transcriptMerkle: buildPipelineMerkle(state, team, input.commitSha, generatedAt),
    v6Governance,
    dora: { selfHealCycles: state.selfHealCount, costUsd: state.costUsd },
  };
  return attachDigests(base, input.diff, input.testLog, ctx.ports.intelligence?.sha256);
}

async function loadPrContext(state: PipelineState, ctx: StageContext) {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const read = (p: string) => ctx.ports.artifacts.read(p);
  const { git } = ctx.ports;
  const [headRes, diff, changedFiles, pccArtifacts] = await Promise.all([
    git.headSha(ctx.repoRoot),
    git.diffText ? git.diffText(ctx.repoRoot, state.baseBranch) : "",
    git.changedFiles ? git.changedFiles(ctx.repoRoot, state.baseBranch) : undefined,
    loadPccArtifacts(artDir, read),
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
    headRes,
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

async function writeReceiptArtifacts(
  l: Awaited<ReturnType<typeof loadPrContext>>,
  state: PipelineState,
  commitSha: string,
  receipt: ProofReceipt,
  ctx: StageContext,
): Promise<{ readonly blueprintMd: string; readonly blockReason?: string }> {
  const write = (p: string, c: string) => ctx.ports.artifacts.write(p, c);
  await write(`${l.artDir}/proof-receipt.json`, JSON.stringify(receipt, null, 2));
  const pcc = evaluatePipelinePcc({ commitSha, diff: l.diff, receipt, artifacts: l.pccArtifacts });
  await write(`${l.artDir}/pcc-bundle.json`, JSON.stringify(pcc.bundle, null, 2));
  await write(`${l.artDir}/pcc-report.json`, JSON.stringify(pcc.report, null, 2));
  ctx.emit(`  PCC: ${pcc.report.verdict} (${pcc.report.passedCount}/${pcc.report.totalGates})`);
  if (pcc.blueprintMarkdown) {
    await write(`${l.artDir}/review-blueprint.md`, `${pcc.blueprintMarkdown}\n`);
  }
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
      pccReport: pcc.report,
      receiptKeys: ctx.ports.receiptKeys,
    },
    write,
    ctx.emit,
  );
  return {
    blueprintMd: pcc.blueprintMarkdown ?? "",
    ...(v12.blockReason ? { blockReason: v12.blockReason } : {}),
  };
}

async function buildReceiptAndPrBody(
  state: PipelineState,
  branch: string,
  ctx: StageContext,
): Promise<{ readonly body: string; readonly blockReason?: string }> {
  const l = await loadPrContext(state, ctx);
  const team = resolveTeamPlan(state, ctx);
  const verdict = l.reviewRes.ok ? parseReviewVerdict(l.reviewRes.value) : null;
  const commitSha = l.headRes.ok ? l.headRes.value : "";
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
    formalProof: l.formalRes.ok ? parseFormalProofArtifact(l.formalRes.value) : undefined,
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
  });
  const fullBody = art.blueprintMd ? `${body}\n\n${art.blueprintMd}\n` : body;
  return art.blockReason ? { body: fullBody, blockReason: art.blockReason } : { body: fullBody };
}

/** Keyed by commit: a resumed run whose branch moved on since the first push has to push again. */
async function pushRunBranch(runId: string, branch: string, ctx: StageContext) {
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!head.ok) return head;
  const key = idempotencyKey("pipeline", runId, "push", branch, head.value);
  return ctx.ports.githubWriter.pushBranch(ctx.fence, key, ctx.repoRoot, branch);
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
  return ok({ updates: { prUrl: created.value.url, appProofStatus: curr.appProofStatus } });
}
