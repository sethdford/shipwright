/**
 * Writes what the PR stage learns from its real inputs: how clear the goal is, the plan's
 * milestones, rules derived from failed gates, and the sealed proof receipt (ADR-0044).
 * It holds no PASS verdict. The boundary, selective-verifier and v9 engines are not run here,
 * because the pipeline does not measure the inputs they need (ADR-0045).
 */
import type { ReceiptKeyring } from "../../../shared/kernel/receipt-seal";
import {
  compileTracesToBehavioralRules,
  type ExecutionFailureTrace,
  renderSocraticRulesMarkdown,
  type SocraticCompileReport,
} from "../../learning";
import {
  type AmbiguityReport,
  compilePlanMilestones,
  type PlanMilestone,
  scoreIssueAmbiguity,
} from "../../planning";
import type { PccReport } from "../../quality";
import type { ProofReceipt } from "../domain/proof-receipt";

export interface PipelineV8Input {
  readonly runId: string;
  readonly commitSha: string;
  readonly goal: string;
  readonly planMd: string;
  readonly receipt: ProofReceipt;
  readonly pccReport: PccReport;
}

export interface PipelineV8Assurance {
  readonly schema: 1;
  readonly clarity: AmbiguityReport;
  readonly milestones: readonly PlanMilestone[];
  readonly socratic: SocraticCompileReport;
  readonly socraticRulesMarkdown: string;
}

function buildFailureTraces(
  runId: string,
  pccReport: PccReport,
  receipt: ProofReceipt,
): readonly ExecutionFailureTrace[] {
  const traces: ExecutionFailureTrace[] = [];
  for (const g of pccReport.gates) {
    if (g.passed) continue;
    traces.push({
      traceId: `${runId}:${g.id}`,
      source: "pcc",
      category: g.id,
      summary: g.detail,
      offendingPattern: g.id,
      targetPath: "pcc-bundle",
      severity: "critical",
    });
  }
  for (const [idx, block] of receipt.verification.diffBlocking.entries()) {
    traces.push({
      traceId: `${runId}:diff-${idx + 1}`,
      source: "cegar",
      category: "diff-integrity",
      summary: block,
      offendingPattern: block.slice(0, 48),
      targetPath: "diff",
      severity: "high",
    });
  }
  return traces;
}

/** Reads the goal, the plan and the failed gates of this run. */
export function evaluatePipelineV8Assurance(input: PipelineV8Input): PipelineV8Assurance {
  const socratic = compileTracesToBehavioralRules(
    buildFailureTraces(input.runId, input.pccReport, input.receipt),
  );
  return {
    schema: 1,
    clarity: scoreIssueAmbiguity(input.goal || ""),
    milestones: compilePlanMilestones(input.planMd || ""),
    socratic,
    socraticRulesMarkdown: socratic.uniqueRules > 0 ? renderSocraticRulesMarkdown(socratic) : "",
  };
}

/** Seals the proof receipt's digest. Without a keyring or a digest it writes nothing and says so. */
async function writeReceiptSeal(
  artDir: string,
  receipt: ProofReceipt,
  keys: ReceiptKeyring | undefined,
  write: (path: string, content: string) => Promise<unknown>,
): Promise<string> {
  const receiptSha256 = receipt.digests?.receiptSha256;
  if (!keys || !receiptSha256) return "not sealed";
  const seal = await keys.seal("pipeline-receipt", receiptSha256);
  await write(`${artDir}/receipt-seal.json`, JSON.stringify({ receiptSha256, seal }, null, 2));
  return `sealed by ${seal.keyId.slice(0, 12)}`;
}

/** Writes v8.0 assurance, the receipt seal, and Socratic rules into pipeline artifacts. */
export async function writeV8PipelineArtifacts(
  artDir: string,
  input: PipelineV8Input,
  write: (path: string, content: string) => Promise<unknown>,
  emit: (msg: string) => void,
  keys?: ReceiptKeyring,
): Promise<PipelineV8Assurance> {
  const v8 = evaluatePipelineV8Assurance(input);
  await write(`${artDir}/v8-assurance.json`, JSON.stringify(v8, null, 2));
  const sealed = await writeReceiptSeal(artDir, input.receipt, keys, write);
  if (v8.socraticRulesMarkdown) {
    await write(`${artDir}/socratic-rules.md`, v8.socraticRulesMarkdown);
  }
  emit(
    `  Receipt: ${sealed}. Plan: ${v8.milestones.length} milestone(s). Rules from failed gates: ${v8.socratic.uniqueRules}`,
  );
  return v8;
}
