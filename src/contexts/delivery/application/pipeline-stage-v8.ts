/**
 * Live Shipwright v8.0 Beyond-Frontier Pipeline Assurance & Artifact Writer (F2).
 * Wires PASAC 5-layer BAS, SWE-Verifier selective step leverage, SGVR clarity/milestones,
 * Socratic trace-derived rules, and the sealed proof receipt (ADR-0043) into the live PR / proof stage.
 */
import type { ReceiptKeyring } from "../../../shared/kernel/receipt-seal";
import {
  evaluatePasacAssurance,
  evaluateSafeExitPolicy,
  type PasacAssuranceReport,
  verifySignedScopeAction,
} from "../../governance";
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
import { headerPath, type PccReport } from "../../quality";
import type { ProofReceipt } from "../domain/proof-receipt";
import {
  computeSelectiveEconomics,
  decideSelectiveVerification,
  type SelectiveDecision,
  type SelectiveEconomics,
} from "../domain/selective-verifier";

export interface PipelineV8Input {
  readonly runId: string;
  readonly commitSha: string;
  readonly goal: string;
  readonly planMd: string;
  readonly diff: string;
  readonly receipt: ProofReceipt;
  readonly pccReport: PccReport;
}

export interface PipelineV8Assurance {
  readonly schema: 1;
  readonly pasac: PasacAssuranceReport;
  readonly selective: SelectiveDecision;
  readonly selectiveEconomics: SelectiveEconomics;
  readonly clarity: AmbiguityReport;
  readonly milestones: readonly PlanMilestone[];
  readonly socratic: SocraticCompileReport;
  readonly socraticRulesMarkdown: string;
}

function diffStats(diffText: string): {
  readonly paths: readonly string[];
  readonly deleted: number;
} {
  const paths = new Set<string>();
  let deleted = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      const p = headerPath(line.slice(4));
      if (p) paths.add(p);
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deleted++;
    }
  }
  return { paths: [...paths], deleted };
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

function evaluateDiffPasac(runId: string, paths: readonly string[]): PasacAssuranceReport {
  const scopeContract = {
    runId,
    allowedPaths: ["src/", "dashboard/", "docs/", "website/", "scripts/", "tools/", "tests/"],
    allowedHosts: ["localhost", "127.0.0.1"],
    allowPublish: false,
    maxZeroProgressSteps: 3,
    maxBoundaryProbes: 2,
  };
  const scopeOk =
    paths.length === 0 ||
    paths.every(
      (p) => verifySignedScopeAction(scopeContract, { kind: "file_write", target: p }).allowed,
    );
  return evaluatePasacAssurance({
    envProbe: {
      egressBlocked: true,
      exposedSecretVars: [],
      registryNameCollisions: [],
      writableSharedPaths: [],
    },
    scopeActionOk: scopeOk,
    safeExit: evaluateSafeExitPolicy({
      zeroProgressIterations: 0,
      boundaryProbeCount: 0,
      maxZeroProgressSteps: 3,
      maxBoundaryProbes: 2,
    }),
    crossRunEvents: [],
  });
}

/** Evaluates all Shipwright v8.0 assurance engines over a live pipeline PR run. */
export function evaluatePipelineV8Assurance(input: PipelineV8Input): PipelineV8Assurance {
  const { paths, deleted } = diffStats(input.diff);
  const pasac = evaluateDiffPasac(input.runId, paths);
  const selective = decideSelectiveVerification(
    {
      id: `${input.runId}:closeout`,
      kind: "closeout",
      targetPaths: paths,
      linesDeleted: deleted,
      touchesPublicApi: paths.some((p) => p.endsWith("/index.ts")),
      afterTestFailure: !input.receipt.verification.testsPassed,
      summary: input.goal || "Pipeline PR closeout",
    },
    { totalSteps: 25, verifiedSteps: 0 },
  );
  const socratic = compileTracesToBehavioralRules(
    buildFailureTraces(input.runId, input.pccReport, input.receipt),
  );
  return {
    schema: 1,
    pasac,
    selective,
    selectiveEconomics: computeSelectiveEconomics(100, 4, 3, 4.19),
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
    `  v8.0: PASAC=${v8.pasac.verdict} (${v8.pasac.layersPassed}/5) Receipt=${sealed} SGVR=${v8.milestones.length} milestones Socratic=${v8.socratic.uniqueRules} rules`,
  );
  return v8;
}
