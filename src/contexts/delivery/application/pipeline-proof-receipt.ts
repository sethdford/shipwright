/** Builds the proof receipt of a pipeline run from the results of its stages (F2). */
import { buildTranscriptMerkleTree, type TranscriptLeaf } from "../domain/merge-train";
import type { PipelineState } from "../domain/pipeline-types";
import type { auditDiffIntegrity, ProofMergeRisk, ProofReceipt } from "../domain/proof-receipt";
import type { planTeam } from "../domain/team-planner";
import type { StageContext } from "./pipeline-stage-intake";
import { evaluatePipelineV6Governance } from "./pipeline-stage-v6";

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
  readonly formalProof?: NonNullable<ProofReceipt["formalProof"]>;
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

export function makeProofReceipt(input: ReceiptInputs): ProofReceipt {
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
      ...(state.oldFailures?.length ? { oldFailures: state.oldFailures } : {}),
      ...(state.coverage ? { coverage: state.coverage } : {}),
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
