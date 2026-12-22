/**
 * Auto-assembles a v7.0 Proof-Carrying Change (PCC) bundle from real pipeline PR artifacts,
 * runs live SatisFix shortcut scanning + Review-by-Exception policy + <250-LOC PCC merge kernel,
 * and fails closed whenever any proof artifact or cryptographic signature is absent (F2).
 */
import { compileExceptionReviewBlueprint, evaluateReviewByException } from "../../governance";
import {
  headerPath,
  type PccBundle,
  type PccReport,
  scanSatisficingSignals,
  verifyProofCarryingChange,
} from "../../quality";
import { assessPccEvidence, describePccEvidence, type PccEvidence } from "../domain/pcc-evidence";
import type { ProofReceipt } from "../domain/proof-receipt";

export interface PipelinePccArtifacts {
  readonly specReport?: {
    readonly digest?: string;
    readonly satisfiable?: boolean;
    readonly specLockPassed?: boolean;
    readonly requirementCount?: number;
  };
  readonly satisfixReport?: {
    readonly coveragePct?: number;
    readonly unboundCount?: number;
    readonly failedCount?: number;
    readonly satisficingSignals?: number;
  };
  readonly patchGuardAudit?: {
    readonly exploitsFound?: number;
    readonly shallowBypassesFound?: number;
    readonly cvesChecked?: number;
  };
  readonly shadowReport?: {
    readonly totalReplayed?: number;
    readonly equivalencePct?: number;
    readonly unexpectedDrifts?: number;
  };
  readonly mutationReport?: {
    readonly killed?: number;
    readonly total?: number;
    readonly killPct?: number;
  };
  readonly attestationSignature?: {
    readonly receiptSha256?: string;
    readonly verified?: boolean;
    readonly slsaLevel?: number;
  };
}

export interface PipelinePccInput {
  readonly commitSha: string;
  readonly diff: string;
  readonly receipt: ProofReceipt;
  readonly artifacts?: PipelinePccArtifacts;
}

export function tryJsonObject(raw?: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function parsePipelinePccArtifacts(raw: {
  readonly specReport?: string;
  readonly satisfixReport?: string;
  readonly patchGuardAudit?: string;
  readonly shadowReport?: string;
  readonly mutationReport?: string;
  readonly attestationSignature?: string;
}): PipelinePccArtifacts {
  return {
    specReport: tryJsonObject(raw.specReport) as PipelinePccArtifacts["specReport"],
    satisfixReport: tryJsonObject(raw.satisfixReport) as PipelinePccArtifacts["satisfixReport"],
    patchGuardAudit: tryJsonObject(raw.patchGuardAudit) as PipelinePccArtifacts["patchGuardAudit"],
    shadowReport: tryJsonObject(raw.shadowReport) as PipelinePccArtifacts["shadowReport"],
    mutationReport: tryJsonObject(raw.mutationReport) as PipelinePccArtifacts["mutationReport"],
    attestationSignature: tryJsonObject(
      raw.attestationSignature,
    ) as PipelinePccArtifacts["attestationSignature"],
  };
}

/**
 * Reports stay in the artifact folder between runs, so a report counts only if it names the commit
 * under review in `commitSha`. Anything else is evidence about another change.
 */
export function reportForCommit(raw: string | undefined, commitSha: string): string | undefined {
  const named = tryJsonObject(raw)?.commitSha;
  return commitSha !== "" && named === commitSha ? raw : undefined;
}

export async function loadPccArtifacts(
  artDir: string,
  commitSha: string,
  read: (path: string) => Promise<{ readonly ok: boolean; readonly value?: string }>,
): Promise<PipelinePccArtifacts> {
  const [spec, satisfix, patchGuard, shadow, mutation, sig] = await Promise.all([
    read(`${artDir}/spec-report.json`),
    read(`${artDir}/satisfix-report.json`),
    read(`${artDir}/patchguard-audit.json`),
    read(`${artDir}/shadow-report.json`),
    read(`${artDir}/mutation-report.json`),
    read(`${artDir}/receipt-signature.json`),
  ]);
  const bound = (r: { readonly ok: boolean; readonly value?: string }) =>
    r.ok ? reportForCommit(r.value, commitSha) : undefined;
  return parsePipelinePccArtifacts({
    specReport: bound(spec),
    satisfixReport: bound(satisfix),
    patchGuardAudit: bound(patchGuard),
    shadowReport: bound(shadow),
    mutationReport: bound(mutation),
    attestationSignature: bound(sig),
  });
}

function extractChangedPaths(diffText: string): readonly string[] {
  const paths: string[] = [];
  for (const line of diffText.split("\n")) {
    if (!line.startsWith("+++ ")) continue;
    const p = headerPath(line.slice(4));
    if (p) paths.push(p);
  }
  return [...new Set(paths)];
}

function buildCorePccFields(input: PipelinePccInput) {
  const art = input.artifacts ?? {};
  const liveSignals = scanSatisficingSignals(input.diff).length;
  const spec = art.specReport;
  const sat = art.satisfixReport;
  const pg = art.patchGuardAudit;
  return {
    spec: {
      digest: typeof spec?.digest === "string" ? spec.digest : "",
      satisfiable: spec?.satisfiable === true,
      specLockPassed: spec?.specLockPassed === true,
      requirementCount: typeof spec?.requirementCount === "number" ? spec.requirementCount : 0,
    },
    formalProof: {
      solver: input.receipt.formalProof?.solver ?? "z3",
      provedCount: input.receipt.formalProof?.proved ?? 0,
      counterexamples: input.receipt.formalProof?.counterexamples ?? 0,
      vacuousCount: 0,
    },
    satisfix: {
      coveragePct: typeof sat?.coveragePct === "number" ? sat.coveragePct : 0,
      unboundCount: typeof sat?.unboundCount === "number" ? sat.unboundCount : 1,
      failedCount: typeof sat?.failedCount === "number" ? sat.failedCount : 0,
      satisficingSignals:
        (typeof sat?.satisficingSignals === "number" ? sat.satisficingSignals : 0) + liveSignals,
    },
    patchGuard: {
      exploitsFound: typeof pg?.exploitsFound === "number" ? pg.exploitsFound : 0,
      shallowBypassesFound:
        typeof pg?.shallowBypassesFound === "number" ? pg.shallowBypassesFound : 0,
      cvesChecked: typeof pg?.cvesChecked === "number" ? pg.cvesChecked : 0,
    },
  };
}

function buildRuntimePccFields(input: PipelinePccInput, changedFiles: readonly string[]) {
  const art = input.artifacts ?? {};
  const exc = evaluateReviewByException(changedFiles);
  const receiptSha = input.receipt.digests?.receiptSha256 ?? "";
  const shadow = art.shadowReport;
  const mut = art.mutationReport;
  const sig = art.attestationSignature;
  const sigMatches =
    Boolean(receiptSha) &&
    sig?.verified === true &&
    sig?.receiptSha256 === receiptSha &&
    typeof sig?.slsaLevel === "number";
  return {
    shadowTwin: {
      totalReplayed: typeof shadow?.totalReplayed === "number" ? shadow.totalReplayed : 0,
      equivalencePct: typeof shadow?.equivalencePct === "number" ? shadow.equivalencePct : 0,
      unexpectedDrifts: typeof shadow?.unexpectedDrifts === "number" ? shadow.unexpectedDrifts : 0,
    },
    mutation: {
      killed: typeof mut?.killed === "number" ? mut.killed : 0,
      total: typeof mut?.total === "number" ? mut.total : 0,
      killPct: typeof mut?.killPct === "number" ? mut.killPct : 0,
    },
    exception: {
      zeroHumanReviewEligible: exc.zeroHumanReviewEligible,
      humanExceptionApproved: input.receipt.verification.reviewApproved,
      exceptionCount: exc.exceptionFiles.length,
    },
    attestation: {
      receiptSha256: receiptSha,
      signatureVerified: sigMatches,
      slsaLevel: sigMatches ? (sig?.slsaLevel ?? 0) : 0,
    },
  };
}

/** Builds an 8-gate fail-closed PccBundle from real artifacts and evaluates it with the <250-LOC PCC kernel. */
export function evaluatePipelinePcc(input: PipelinePccInput): {
  readonly bundle: PccBundle;
  readonly report: PccReport;
  readonly evidence: PccEvidence;
  readonly summary: string;
  readonly blueprintMarkdown?: string;
} {
  const changedFiles = extractChangedPaths(input.diff);
  const exc = evaluateReviewByException(changedFiles);
  const bundle: PccBundle = {
    schema: 1,
    commitSha: input.commitSha || "0000000000000000000000000000000000000000",
    ...buildCorePccFields(input),
    ...buildRuntimePccFields(input, changedFiles),
  };
  const blueprintMarkdown =
    exc.exceptionFiles.length > 0
      ? compileExceptionReviewBlueprint(
          changedFiles,
          exc.exceptionFiles.map((f) => ({ path: f.path, category: f.plane, reason: f.reason })),
        ).markdown
      : undefined;
  const report = verifyProofCarryingChange(bundle);
  const evidence = assessPccEvidence(input.artifacts ?? {}, input.receipt.formalProof);
  const summary = describePccEvidence(evidence, {
    passedCount: report.passedCount,
    totalGates: report.totalGates,
    allow: report.allowZeroHumanMerge,
  });
  return {
    bundle,
    report,
    evidence,
    summary,
    ...(blueprintMarkdown ? { blueprintMarkdown } : {}),
  };
}
