/**
 * Splits the merge kernel's failed gates into "evidence says no" and "nobody looked" (F1, pure).
 * The first stops the pull request. The second does not, but it must be said, and it can never
 * count as proof (ADR-0045).
 */
export interface PccEvidenceArtifacts {
  readonly specReport?: { readonly satisfiable?: boolean };
  readonly satisfixReport?: { readonly failedCount?: number };
  readonly patchGuardAudit?: {
    readonly exploitsFound?: number;
    readonly shallowBypassesFound?: number;
  };
  readonly shadowReport?: { readonly unexpectedDrifts?: number };
  readonly mutationReport?: object;
  readonly attestationSignature?: object;
}

export interface PccEvidence {
  /** Checks that produced no report for this change. */
  readonly missing: readonly string[];
  /** Checks whose report contradicts the change. */
  readonly contradicted: readonly string[];
}

const positive = (n: unknown): n is number => typeof n === "number" && n > 0;

function contradictions(a: PccEvidenceArtifacts, counterexamples: number): readonly string[] {
  const exploits =
    Number(a.patchGuardAudit?.exploitsFound ?? 0) +
    Number(a.patchGuardAudit?.shallowBypassesFound ?? 0);
  return [
    ...(a.specReport?.satisfiable === false ? ["the spec contradicts itself"] : []),
    ...(positive(counterexamples)
      ? [`the formal proof has ${counterexamples} counterexample(s)`]
      : []),
    ...(positive(a.satisfixReport?.failedCount)
      ? [`${a.satisfixReport.failedCount} requirement(s) failed`]
      : []),
    ...(positive(exploits) ? [`${exploits} known vulnerability pattern(s) found`] : []),
    ...(positive(a.shadowReport?.unexpectedDrifts)
      ? [`${a.shadowReport.unexpectedDrifts} unexpected behavior change(s) in replay`]
      : []),
  ];
}

export function assessPccEvidence(
  a: PccEvidenceArtifacts,
  formalProof: { readonly counterexamples: number; readonly verdict: string } | undefined,
): PccEvidence {
  const present: readonly (readonly [string, unknown])[] = [
    ["spec check", a.specReport],
    ["formal proof", formalProof],
    ["requirement coverage", a.satisfixReport],
    ["vulnerability patterns", a.patchGuardAudit],
    ["replay against the old version", a.shadowReport],
    ["mutation tests", a.mutationReport],
    ["signed build attestation", a.attestationSignature],
  ];
  const found = formalProof?.verdict === "counterexample" ? 1 : 0;
  return {
    missing: present.filter(([, value]) => value === undefined).map(([name]) => name),
    contradicted: contradictions(a, Math.max(found, formalProof?.counterexamples ?? 0)),
  };
}

/** One line for the console and the PR body. It never says "proved" unless every gate passed. */
export function describePccEvidence(
  e: PccEvidence,
  report: { readonly passedCount: number; readonly totalGates: number; readonly allow: boolean },
): string {
  const score = `${report.passedCount} of ${report.totalGates} merge gates passed`;
  if (e.contradicted.length > 0) return `${score}. Rejected: ${e.contradicted.join("; ")}.`;
  if (report.allow) return `${score}.`;
  const missing = e.missing.length > 0 ? ` Not run for this change: ${e.missing.join(", ")}.` : "";
  return `${score}.${missing} This change is not proven; the merge rule decides whether a person must review it.`;
}
