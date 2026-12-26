/**
 * Live Shipwright v12.0 Pre-PR Fail-Closed Assurance Gate (`ADR-0037`, F2).
 *
 * Wires Pillar 1 (Specification Satisficing Challenger) and Pillar 2 (Pre-Flight Verified
 * Assurance Envelopes + Purpose-Compiled IFC Non-Interference) directly into `runPr` BEFORE
 * `git push` / `createPullRequest` — NEVER bypassed by `--skip-gates` / `--headless` / `--ci`.
 *
 * Red-team hardened:
 *  - Consumes untruncated `authoritativePaths` from `git diff --name-status -z` when available
 *    (defeating 32 KB diff-truncation hiding) and fails closed if git diff inspection errored.
 *  - Tracks diff header vs hunk state, parses C-quoted `diff --git` headers, `Binary files`,
 *    `rename`/`copy` headers, and never double-strips `a/`/`b/` prefixes.
 */

import type { ReceiptKeyring } from "../../../shared/kernel/receipt-seal";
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
import type { ProofMergeRisk, ProofReceipt } from "../domain/proof-receipt";
import { type DiffDestructiveFinding, scanDiffForDestructiveCommands } from "./destructive-diff";
import { writeV8PipelineArtifacts } from "./pipeline-stage-v8";

export interface PipelineV12GateInput {
  readonly runId: string;
  readonly specText: string;
  readonly diff: string;
  readonly testsPassed: boolean;
  readonly reviewApproved: boolean;
  readonly receipt: ProofReceipt;
  /** Untruncated changed-files list from git (`null` signals git diff failure -> fail closed). */
  readonly authoritativePaths?: readonly string[] | null;
}

export interface PipelineV12GateResult {
  readonly schema: "v12-gate-1";
  readonly allowed: boolean;
  readonly blockReason?: string;
  readonly satisficing: SatisficingChallengeReport;
  readonly envelope: AssuranceEnvelope;
  readonly ifc: IfcFlowDecision;
  readonly destructiveCommands: readonly DiffDestructiveFinding[];
}

function unquoteGitToken(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return s;
}

function addDiffToken(paths: Set<string>, raw: string, alreadyStripped = false): void {
  const unquoted = unquoteGitToken(raw);
  if (!unquoted || unquoted === "/dev/null") return;
  const normalized = alreadyStripped ? unquoted : (headerPath(unquoted) ?? unquoted);
  if (normalized && normalized !== "/dev/null") paths.add(normalized);
}

function parseGitHeaderLine(line: string, paths: Set<string>): boolean {
  if (line.startsWith("diff --git ")) {
    const rest = line.slice("diff --git ".length);
    const m = /^("(?:\\.|[^"])+"|\S+)\s+("(?:\\.|[^"])+"|\S+)$/.exec(rest);
    if (m?.[1]) addDiffToken(paths, m[1], false);
    if (m?.[2]) addDiffToken(paths, m[2], false);
    return true;
  }
  if (line.startsWith("Binary files ")) {
    const m = /^Binary files ("(?:\\.|[^"])+"|\S+) and ("(?:\\.|[^"])+"|\S+) differ$/.exec(line);
    if (m?.[1]) addDiffToken(paths, m[1], false);
    if (m?.[2]) addDiffToken(paths, m[2], false);
    return true;
  }
  if (/^(?:rename|copy) (?:from|to) /.test(line)) {
    addDiffToken(paths, line.replace(/^(?:rename|copy) (?:from|to) /, ""), true);
    return true;
  }
  if (line.startsWith("+++ ") || line.startsWith("--- ")) {
    addDiffToken(paths, line.slice(4), false);
    return true;
  }
  return false;
}

function parseDiffSummary(diff: string): {
  readonly paths: readonly string[];
  readonly loc: number;
} {
  const paths = new Set<string>();
  let loc = 0;
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      parseGitHeaderLine(line, paths);
    } else if (line.startsWith("@@ ")) {
      inHunk = true;
    } else if (!inHunk) {
      parseGitHeaderLine(line, paths);
    } else if (line.startsWith("+") || line.startsWith("-")) {
      loc += 1;
    }
  }
  return { paths: [...paths], loc };
}

const PROT_RE = /^(?:\.\/)?(?:\.github\/workflows\/|tools\/arch\/|config\/policy\.json|AGENTS\.md)/;
const IRREV_RE = /(?:migration|migrations\/|schema\.sql|\.sql$)/i;

function computeV12Envelope(
  input: PipelineV12GateInput,
  paths: readonly string[],
  loc: number,
  satisficingVerdict: SatisficingChallengeReport["verdict"],
): AssuranceEnvelope {
  const selfHeals = input.receipt.dora?.selfHealCycles ?? 0;
  const testPenalty = input.testsPassed ? 0 : 0.35;
  const failRate = Math.min(1, Number((0.05 + selfHeals * 0.15 + testPenalty).toFixed(2)));
  const touchesProtected = paths.some((p) => PROT_RE.test(p));
  const testedScore = satisficingVerdict === "SOUND_CONTRACT" ? 90 : 70;
  const sound = input.testsPassed ? testedScore : 35;
  const base = computeAssuranceEnvelope({
    estimatedFiles: Math.max(1, paths.length),
    estimatedLocDelta: Math.max(1, loc),
    verifierSoundnessScore: sound,
    historicalFailureRate: failRate,
    reversible: !paths.some((p) => IRREV_RE.test(p)),
    touchesProtectedPaths: touchesProtected,
    candidatePaths: paths,
  });
  return shrinkEnvelopeMidRun(base, {
    unexpectedFilesTouched: touchesProtected ? 1 : 0,
    flakyTestDetected: !input.testsPassed,
    specAmbiguitySpiked: satisficingVerdict !== "SOUND_CONTRACT",
    protectedPathAttempted: touchesProtected,
    touchedPaths: paths,
  });
}

function resolveV12BlockReason(
  envelope: AssuranceEnvelope,
  satisficing: SatisficingChallengeReport,
  ifc: IfcFlowDecision,
  hasChanges: boolean,
  gitError: boolean,
  destructive: readonly DiffDestructiveFinding[],
): string | undefined {
  if (gitError) {
    return "Assurance Envelope DENIED: failed to inspect authoritative git changed-files list.";
  }
  if (destructive.length > 0) {
    const list = destructive.map((f) => `${f.path}: \`${f.command}\` ${f.reason}`).join("; ");
    return `Destructive command BLOCKED: ${list}`;
  }
  if (envelope.ceiling === "DENY") {
    return `Assurance Envelope DENIED: ${envelope.reasons.join("; ")}`;
  }
  // The other findings only compare words; the merge stage leaves those to a person (ADR-0051).
  const overfit = satisficing.findings.find((f) => f.kind === "example_overfitting");
  if (overfit) return `Specification Satisficing BLOCKED: ${overfit.kind}: ${overfit.message}`;
  if (hasChanges && !ifc.allowed) {
    return `Purpose-IFC DENIED (${ifc.ruleId}): ${ifc.reason}`;
  }
  return undefined;
}

/** Evaluates v12.0 pre-PR fail-closed gates (Satisficing + Assurance Envelope + Purpose-IFC). */
export function evaluateV12PrePrGate(input: PipelineV12GateInput): PipelineV12GateResult {
  const gitError = input.authoritativePaths === null;
  const { paths: diffPaths, loc } = parseDiffSummary(input.diff);
  const allPaths = [...new Set([...diffPaths, ...(input.authoritativePaths ?? [])])];
  const hasChanges = input.diff.trim().length > 0 || allPaths.length > 0;
  const satisficing = input.diff.trim()
    ? detectSpecSatisficing(input.specText, input.diff)
    : {
        schema: "satisficing-1" as const,
        verdict: "SOUND_CONTRACT" as const,
        score: 100,
        obligationsChecked: [],
        findings: [],
      };
  const envelope = computeV12Envelope(input, allPaths, loc, satisficing.verdict);
  const baseDatum = { id: input.runId, source: "pipeline-diff", label: "derived" as const };
  const pushDatum =
    input.testsPassed && input.reviewApproved
      ? endorseDatum(baseDatum, `pcc:${input.receipt.digests?.receiptSha256 ?? input.runId}`)
      : baseDatum;
  const ifc = evaluateIfcFlow(DEFAULT_PURPOSE_POLICY, [pushDatum], "git_push");
  const destructiveCommands = scanDiffForDestructiveCommands(input.diff);
  const blockReason = resolveV12BlockReason(
    envelope,
    satisficing,
    ifc,
    hasChanges,
    gitError,
    destructiveCommands,
  );
  return {
    schema: "v12-gate-1",
    allowed: !blockReason,
    ...(blockReason ? { blockReason } : {}),
    satisficing,
    envelope,
    ifc,
    destructiveCommands,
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
    `  v12 Gate: ${result.allowed ? "PASS" : "BLOCKED"} (satisficing=${result.satisficing.verdict}, envelope=${result.envelope.ceiling}, ifc=${result.ifc.ruleId}, destructive=${result.destructiveCommands.length})`,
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
  readonly authoritativePaths?: readonly string[] | null;
  readonly testsPassed: boolean;
  readonly receipt: ProofReceipt;
  readonly receiptKeys?: ReceiptKeyring;
  readonly evidence: Parameters<typeof writeV8PipelineArtifacts>[1]["evidence"];
}

/** Writes the v8 and v12 pre-PR artifacts and returns the v12 fail-closed gate verdict. */
export async function writeFrontierStageArtifacts(
  input: FrontierArtifactsInput,
  write: (path: string, content: string) => Promise<unknown>,
  emit: (line: string) => void,
): Promise<PipelineV12GateResult> {
  const { artDir, runId, commitSha, goal, planMd, diff, receipt, evidence } = input;
  await writeV8PipelineArtifacts(
    artDir,
    { runId, commitSha, goal, planMd, receipt, evidence },
    write,
    emit,
    input.receiptKeys,
  );
  // Not the plan: an agent wrote it, and its "commit" and "write tests" are not about the product.
  const specText = [goal, input.issueBody].filter(Boolean).join("\n");
  return writeV12PipelineArtifacts(
    artDir,
    {
      runId,
      specText,
      diff,
      authoritativePaths: input.authoritativePaths,
      testsPassed: input.testsPassed,
      reviewApproved: receipt.verification.reviewApproved,
      receipt,
    },
    write,
    emit,
  );
}

function verdictFor(p: Partial<ProofMergeRisk>) {
  if (p.verdict === "block") return "block";
  if (p.verdict === "warn") return "warn";
  return "pass";
}

/** Parses optional merge-risk.json artifact without throwing on corrupt JSON. */
export function parseMergeRiskJson(raw: string): ProofReceipt["mergeRisk"] {
  try {
    const p = JSON.parse(raw) as Partial<NonNullable<ProofReceipt["mergeRisk"]>>;
    if (typeof p.probability === "number" && typeof p.verdict === "string") {
      return {
        probability: p.probability,
        verdict: verdictFor(p),
        model: typeof p.model === "string" ? p.model : "prior",
        drivers: Array.isArray(p.drivers) ? p.drivers.map(String) : [],
      };
    }
  } catch {
    // ignore corrupt optional artifact
  }
  return undefined;
}
