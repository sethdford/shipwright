/**
 * Live Shipwright v12.0 Pre-PR Fail-Closed Assurance Gate (`ADR-0037`, F2).
 *
 * Wires Pillar 1 (Specification Satisficing Challenger) and Pillar 2 (Pre-Flight Verified
 * Assurance Envelopes + Purpose-Compiled IFC Non-Interference) directly into `runPr` BEFORE
 * `git push` / `createPullRequest`. Fails closed on:
 *   - `SATISFICING_BLOCKED` (hardcoded spec examples or missing blocking implicit obligations)
 *   - `DENY` Assurance Envelope (protected/escaping paths attempted)
 *   - `IFC` violation on `git_push` without deterministic endorsement
 */
import {
  type AssuranceEnvelope,
  computeAssuranceEnvelope,
  DEFAULT_PURPOSE_POLICY,
  endorseDatum,
  evaluateIfcFlow,
  type IfcFlowDecision,
  shrinkEnvelopeMidRun,
} from "../../governance";
import { detectSpecSatisficing, type SatisficingChallengeReport } from "../../planning";
import { headerPath } from "../../quality";
import type { ProofReceipt } from "../domain/proof-receipt";
import { writeV8PipelineArtifacts } from "./pipeline-stage-v8";
import { writeV9PipelineArtifacts } from "./pipeline-stage-v9";

export interface PipelineV12GateInput {
  readonly runId: string;
  readonly specText: string;
  readonly diff: string;
  readonly testsPassed: boolean;
  readonly reviewApproved: boolean;
  readonly receipt: ProofReceipt;
}

export interface PipelineV12GateResult {
  readonly schema: "v12-gate-1";
  readonly allowed: boolean;
  readonly blockReason?: string;
  readonly satisficing: SatisficingChallengeReport;
  readonly envelope: AssuranceEnvelope;
  readonly ifc: IfcFlowDecision;
}

function addHeaderPath(paths: Set<string>, raw: string): void {
  const p = headerPath(raw);
  if (p && p !== "/dev/null") paths.add(p);
}

function parseDiffSummary(diff: string): {
  readonly paths: readonly string[];
  readonly loc: number;
} {
  const paths = new Set<string>();
  let loc = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      addHeaderPath(paths, line.slice(4));
    } else if (line.startsWith("rename from ") || line.startsWith("rename to ")) {
      addHeaderPath(paths, line.replace(/^rename (?:from|to) /, ""));
    } else if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (m?.[1]) addHeaderPath(paths, m[1]);
      if (m?.[2]) addHeaderPath(paths, m[2]);
    } else if (
      (line.startsWith("+") || line.startsWith("-")) &&
      !line.startsWith("+++") &&
      !line.startsWith("---")
    ) {
      loc += 1;
    }
  }
  return { paths: [...paths], loc };
}

function computeV12Envelope(
  input: PipelineV12GateInput,
  paths: readonly string[],
  loc: number,
  satisficingVerdict: SatisficingChallengeReport["verdict"],
): AssuranceEnvelope {
  const selfHeals = input.receipt.dora?.selfHealCycles ?? 0;
  const base = computeAssuranceEnvelope({
    estimatedFiles: Math.max(1, paths.length),
    estimatedLocDelta: Math.max(1, loc),
    verifierSoundnessScore: input.testsPassed ? 90 : 40,
    historicalFailureRate: selfHeals > 0 ? 0.25 : 0.05,
    reversible: true,
    touchesProtectedPaths: false,
    candidatePaths: paths,
  });
  return shrinkEnvelopeMidRun(base, {
    unexpectedFilesTouched: 0,
    flakyTestDetected: !input.testsPassed,
    specAmbiguitySpiked: satisficingVerdict !== "SOUND_CONTRACT",
    protectedPathAttempted: false,
    touchedPaths: paths,
  });
}

function resolveV12BlockReason(
  envelope: AssuranceEnvelope,
  satisficing: SatisficingChallengeReport,
  ifc: IfcFlowDecision,
  hasDiff: boolean,
): string | undefined {
  if (envelope.ceiling === "DENY") {
    return `Assurance Envelope DENIED: ${envelope.reasons.join("; ")}`;
  }
  if (satisficing.verdict === "SATISFICING_BLOCKED") {
    const details = satisficing.findings
      .filter((f) => f.severity === "block")
      .map((f) => `${f.kind}: ${f.message}`)
      .join("; ");
    return `Specification Satisficing BLOCKED: ${details}`;
  }
  if (hasDiff && !ifc.allowed) {
    return `Purpose-IFC DENIED (${ifc.ruleId}): ${ifc.reason}`;
  }
  return undefined;
}

/** Evaluates v12.0 pre-PR fail-closed gates (Satisficing + Assurance Envelope + Purpose-IFC). */
export function evaluateV12PrePrGate(input: PipelineV12GateInput): PipelineV12GateResult {
  const hasDiff = input.diff.trim().length > 0;
  const { paths, loc } = parseDiffSummary(input.diff);
  const satisficing = hasDiff
    ? detectSpecSatisficing(input.specText, input.diff)
    : {
        schema: "satisficing-1" as const,
        verdict: "SOUND_CONTRACT" as const,
        score: 100,
        obligationsChecked: [],
        findings: [],
      };
  const envelope = computeV12Envelope(input, paths, loc, satisficing.verdict);
  const baseDatum = { id: input.runId, source: "pipeline-diff", label: "derived" as const };
  const pushDatum =
    input.testsPassed && input.reviewApproved
      ? endorseDatum(baseDatum, `pcc:${input.receipt.digests?.receiptSha256 ?? input.runId}`)
      : baseDatum;
  const ifc = evaluateIfcFlow(DEFAULT_PURPOSE_POLICY, [pushDatum], "git_push");
  const blockReason = resolveV12BlockReason(envelope, satisficing, ifc, hasDiff);
  return {
    schema: "v12-gate-1",
    allowed: !blockReason,
    ...(blockReason ? { blockReason } : {}),
    satisficing,
    envelope,
    ifc,
  };
}

export async function writeV12PipelineArtifacts(
  artDir: string,
  input: PipelineV12GateInput,
  write: (path: string, content: string) => Promise<unknown>,
  emit: (line: string) => void,
): Promise<PipelineV12GateResult> {
  const result = evaluateV12PrePrGate(input);
  await write(`${artDir}/v12-singularity.json`, JSON.stringify(result, null, 2));
  emit(
    `  v12 Gate: ${result.allowed ? "PASS" : "BLOCKED"} (satisficing=${result.satisficing.verdict}, envelope=${result.envelope.ceiling}, ifc=${result.ifc.ruleId})`,
  );
  return result;
}

export interface FrontierArtifactsInput {
  readonly artDir: string;
  readonly runId: string;
  readonly commitSha: string;
  readonly goal: string;
  readonly issueBody?: string;
  readonly planMd: string;
  readonly diff: string;
  readonly testsPassed: boolean;
  readonly receipt: ProofReceipt;
  readonly pccReport: Parameters<typeof writeV8PipelineArtifacts>[1]["pccReport"];
}

/** Writes v8, v9, and v12 pre-PR artifacts and returns the v12 fail-closed gate verdict. */
export async function writeFrontierStageArtifacts(
  input: FrontierArtifactsInput,
  write: (path: string, content: string) => Promise<unknown>,
  emit: (line: string) => void,
): Promise<PipelineV12GateResult> {
  await writeV8PipelineArtifacts(
    input.artDir,
    {
      runId: input.runId,
      commitSha: input.commitSha,
      goal: input.goal,
      planMd: input.planMd,
      diff: input.diff,
      receipt: input.receipt,
      pccReport: input.pccReport,
    },
    write,
    emit,
  );
  await writeV9PipelineArtifacts(
    input.artDir,
    { runId: input.runId, commitSha: input.commitSha, diff: input.diff, receipt: input.receipt },
    write,
    emit,
  );
  const specText = [input.goal, input.issueBody, input.planMd].filter(Boolean).join("\n");
  return writeV12PipelineArtifacts(
    input.artDir,
    {
      runId: input.runId,
      specText,
      diff: input.diff,
      testsPassed: input.testsPassed,
      reviewApproved: input.receipt.verification.reviewApproved,
      receipt: input.receipt,
    },
    write,
    emit,
  );
}

/** Parses optional merge-risk.json artifact without throwing on corrupt JSON. */
export function parseMergeRiskJson(raw: string): ProofReceipt["mergeRisk"] {
  try {
    const p = JSON.parse(raw) as Partial<NonNullable<ProofReceipt["mergeRisk"]>>;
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
