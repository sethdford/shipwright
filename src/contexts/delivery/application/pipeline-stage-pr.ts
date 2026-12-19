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
import { evaluatePipelinePcc } from "./pipeline-stage-pcc";
import { evaluatePipelineV6Governance, parseFormalProofArtifact } from "./pipeline-stage-v6";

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

function parseMergeRiskJson(raw: string): ProofMergeRisk | undefined {
  try {
    const p = JSON.parse(raw) as Partial<ProofMergeRisk>;
    if (typeof p.probability === "number" && typeof p.verdict === "string") {
      return {
        probability: p.probability,
        verdict: p.verdict === "block" ? "block" : p.verdict === "warn" ? "warn" : "pass",
        model: typeof p.model === "string" ? p.model : "prior",
        drivers: Array.isArray(p.drivers) ? p.drivers.map(String) : [],
      };
    }
  } catch {
    // ignore corrupt optional artifact
  }
  return undefined;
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
  const [headRes, diff, planRes, reviewRes, proofRes, testRes, riskRes, formalRes] =
    await Promise.all([
      ctx.ports.git.headSha(ctx.repoRoot),
      ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
      ctx.ports.artifacts.read(`${artDir}/plan.md`),
      ctx.ports.artifacts.read(`${artDir}/review.md`),
      ctx.ports.artifacts.read(`${artDir}/proof-section.md`),
      ctx.ports.artifacts.read(`${artDir}/test-results.log`),
      ctx.ports.artifacts.read(`${artDir}/merge-risk.json`),
      ctx.ports.artifacts.read(`${artDir}/formal-proof.json`),
    ]);
  return { artDir, headRes, diff, planRes, reviewRes, proofRes, testRes, riskRes, formalRes };
}

async function writeReceiptArtifacts(
  artDir: string,
  commitSha: string,
  diff: string,
  receipt: ProofReceipt,
  ctx: StageContext,
): Promise<void> {
  await ctx.ports.artifacts.write(`${artDir}/proof-receipt.json`, JSON.stringify(receipt, null, 2));
  const pcc = evaluatePipelinePcc({ commitSha, diff, receipt });
  await ctx.ports.artifacts.write(`${artDir}/pcc-report.json`, JSON.stringify(pcc.report, null, 2));
}

async function buildReceiptAndPrBody(
  state: PipelineState,
  branch: string,
  ctx: StageContext,
): Promise<string> {
  const loaded = await loadPrContext(state, ctx);
  const team = resolveTeamPlan(state, ctx);
  const verdict = loaded.reviewRes.ok ? parseReviewVerdict(loaded.reviewRes.value) : null;
  const commitSha = loaded.headRes.ok ? loaded.headRes.value : "";
  const receipt = makeProofReceipt({
    state,
    branch,
    commitSha,
    diff: loaded.diff,
    testLog: loaded.testRes.ok ? loaded.testRes.value : "",
    team,
    integrity: auditDiffIntegrity(loaded.diff),
    reviewApproved: state.reviewApproved || verdict?.approved === true,
    mergeRisk: loaded.riskRes.ok ? parseMergeRiskJson(loaded.riskRes.value) : undefined,
    formalProof: loaded.formalRes.ok ? parseFormalProofArtifact(loaded.formalRes.value) : undefined,
    ctx,
  });
  await writeReceiptArtifacts(loaded.artDir, commitSha, loaded.diff, receipt, ctx);
  const planSummary = loaded.planRes.ok
    ? loaded.planRes.value.split("\n").slice(0, 12).join("\n")
    : "";
  return renderPrBodyWithProof({
    goal: state.goal,
    issueNumber: state.issueNumber,
    planSummary,
    teamPlan: team,
    receipt,
    reviewSummary: verdict?.summary ?? "Review completed.",
    appProofSection: loaded.proofRes.ok ? loaded.proofRes.value : "",
  });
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
  const body = await buildReceiptAndPrBody(curr, branch, ctx);
  if (ctx.opts.noGithub) {
    ctx.emit("  GitHub disabled (--no-github) — proof receipt written, skipping PR creation");
    return ok({ updates: { appProofStatus: curr.appProofStatus } });
  }
  const pushKey = idempotencyKey("pipeline", curr.runId, "push", branch);
  const pushed = await ctx.ports.githubWriter.pushBranch(ctx.fence, pushKey, ctx.repoRoot, branch);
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
