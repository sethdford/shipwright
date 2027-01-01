/** Builds the proof receipt of a pipeline run from the results of its stages (F2). */

import type { PipelineState, StageId } from "../domain/pipeline-types";
import type { auditDiffIntegrity, ProofMergeRisk, ProofReceipt } from "../domain/proof-receipt";
import { stageModel } from "../domain/stage-settings";
import type { AgentRoleName, planTeam } from "../domain/team-planner";
import { buildTranscriptMerkleTree, type TranscriptLeaf } from "../domain/transcript-tree";
import type { StageContext } from "./pipeline-stage-intake";
import { evaluatePipelineV6Governance } from "./pipeline-stage-v6";

/** The agent that does a stage's work. Every other stage is Shipwright's own code, without a model. */
export const STAGE_AGENT: Readonly<Partial<Record<StageId, AgentRoleName>>> = {
  plan: "planner",
  design: "architect",
  build: "builder",
  review: "evaluator",
};

/** One leaf for each stage that the run finished, with the agent and model that did it. */
export function stageLeaves(
  state: PipelineState,
  team: ReturnType<typeof planTeam>,
  run: { readonly model: string; readonly commitSha: string; readonly at: string },
): readonly TranscriptLeaf[] {
  const done = state.stages.filter(({ id }) => state.stageStatuses[id] === "complete");
  return done.map(({ id }, idx) => {
    const actor = STAGE_AGENT[id];
    const role = team.roles.find((r) => r.role === actor);
    return {
      seq: idx + 1,
      actor: actor ?? "shipwright",
      modelFamily: actor ? stageModel(state, id, run.model, role?.model) : "",
      tool: `stage:${id}`,
      target: state.issueNumber ? `issue-${state.issueNumber}` : state.runId,
      digest: `complete:${run.commitSha.slice(0, 12) || "head"}`,
      timestamp: run.at,
    };
  });
}

function buildPipelineMerkle(input: ReceiptInputs, at: string): ProofReceipt["transcriptMerkle"] {
  const run = { model: input.ctx.opts.model, commitSha: input.commitSha, at };
  const leaves = stageLeaves(input.state, input.team, run);
  if (leaves.length === 0) return undefined;
  const tree = buildTranscriptMerkleTree(leaves);
  return {
    root: tree.root,
    leafCount: tree.leafCount,
    modelFamilies: tree.modelFamilies.filter(Boolean),
  };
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
    transcriptMerkle: buildPipelineMerkle(input, generatedAt),
    v6Governance,
    dora: { selfHealCycles: state.selfHealCount, costUsd: state.costUsd },
  };
  return attachDigests(base, input.diff, input.testLog, ctx.ports.intelligence?.sha256);
}
