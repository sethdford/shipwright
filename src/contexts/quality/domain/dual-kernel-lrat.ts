/**
 * Shipwright v13.0 Pillar 3 (ADR-0038): Independent LRAT Proof-Certificate Verifier &
 * Lean4Export Definitional-Cone Auditor (F1 pure domain).
 *
 * Grounded in `sethdford/ai-research` v39.1.0 (`dual-kernel-rs`, `lean4export-fidelity-audit`,
 * `TrieLRAT`):
 *  - Verifies checkable UNSAT proof certificates in LRAT format via strict Reverse Unit
 *    Propagation (RUP) over explicit hint chains — zero trust in solver stdout strings.
 *  - Audits `lean4export` v3.0 wire streams for forbidden axioms (`sorryAx`, `Lean.ofReduceBool`,
 *    `Lean.trustCompiler`), non-standard axioms, and `#OPAQ`/`#OPAQUE` export defects.
 *  - Parses and validates independent Rust `dual-kernel-rs --self-test` JSON outputs.
 */

export interface CnfClause {
  readonly id: number;
  readonly literals: readonly number[];
}

export interface LratStep {
  readonly id: number;
  readonly kind: "add" | "delete";
  readonly literals?: readonly number[];
  readonly hints: readonly number[];
}

export interface LratVerificationResult {
  readonly schema: "lrat-verify-1";
  readonly verified: boolean;
  readonly derivedEmptyClause: boolean;
  readonly stepsChecked: number;
  readonly activeClauses: number;
  readonly reason: string;
}

export interface LeanExportAuditResult {
  readonly schema: "lean4export-audit-1";
  readonly passed: boolean;
  readonly opaqueMarkers: number;
  readonly forbiddenAxioms: readonly string[];
  readonly nonStandardAxioms: readonly string[];
  readonly theoremCount: number;
  readonly violations: readonly string[];
}

export interface DualKernelSelfTestVerdict {
  readonly verifier: string;
  readonly zeroExternalCrates: boolean;
  readonly sha256Kat: string;
  readonly total: number;
  readonly tp: number;
  readonly tn: number;
  readonly fp: number;
  readonly fn: number;
  readonly passed: boolean;
}

const STANDARD_AXIOMS = new Set(["propext", "Classical.choice", "Quot.sound"]);
const FORBIDDEN_AXIOMS = new Set(["sorryAx", "Lean.ofReduceBool", "Lean.trustCompiler"]);

function checkRupStep(
  clauseDb: Map<number, readonly number[]>,
  candidateLiterals: readonly number[],
  hints: readonly number[],
): string | null {
  const assignedTrue = new Set<number>();
  for (const lit of candidateLiterals) {
    if (lit === 0) return "Literal 0 is invalid inside a clause.";
    if (assignedTrue.has(lit)) return null; // tautological candidate
    assignedTrue.add(-lit);
  }
  for (const hintId of hints) {
    const hintClause = clauseDb.get(hintId);
    if (!hintClause) return `Hint clause #${hintId} does not exist or was deleted.`;
    let satisfied = false;
    let unassignedLit: number | null = null;
    let unassignedCount = 0;
    for (const lit of hintClause) {
      if (assignedTrue.has(lit)) {
        satisfied = true;
        break;
      }
      if (!assignedTrue.has(-lit)) {
        unassignedCount += 1;
        unassignedLit = lit;
      }
    }
    if (satisfied) continue;
    if (unassignedCount === 0) return null; // RUP conflict derived!
    if (unassignedCount === 1 && unassignedLit !== null) {
      assignedTrue.add(unassignedLit);
      continue;
    }
    return `Hint clause #${hintId} is not unit (${unassignedCount} unassigned literals).`;
  }
  return "Hint chain ended without deriving a conflict (not RUP).";
}

function applyLratStep(
  clauseDb: Map<number, readonly number[]>,
  step: LratStep,
): { readonly error?: string; readonly emptyDerived: boolean } {
  if (step.kind === "delete") {
    for (const delId of step.hints) clauseDb.delete(delId);
    return { emptyDerived: false };
  }
  if (!Number.isInteger(step.id) || step.id <= 0 || clauseDb.has(step.id)) {
    return { error: `Invalid or duplicate clause id #${step.id}.`, emptyDerived: false };
  }
  const lits = step.literals ?? [];
  const err = checkRupStep(clauseDb, lits, step.hints);
  if (err) return { error: `Step #${step.id}: ${err}`, emptyDerived: false };
  clauseDb.set(step.id, lits);
  return { emptyDerived: lits.length === 0 };
}

function lratResult(
  verified: boolean,
  stepsChecked: number,
  activeClauses: number,
  reason: string,
): LratVerificationResult {
  return {
    schema: "lrat-verify-1",
    verified,
    derivedEmptyClause: verified,
    stepsChecked,
    activeClauses,
    reason,
  };
}

/** Independently checks an LRAT UNSAT proof certificate against a CNF formula via RUP. */
export function verifyLratCertificate(
  formula: readonly CnfClause[],
  steps: readonly LratStep[],
): LratVerificationResult {
  const clauseDb = new Map<number, readonly number[]>();
  for (const c of formula) {
    if (!Number.isInteger(c.id) || c.id <= 0 || clauseDb.has(c.id)) {
      return lratResult(false, 0, clauseDb.size, `Malformed or duplicate CNF clause id #${c.id}.`);
    }
    clauseDb.set(c.id, c.literals);
  }
  let checked = 0;
  for (const step of steps) {
    checked += 1;
    const res = applyLratStep(clauseDb, step);
    if (res.error) return lratResult(false, checked, clauseDb.size, res.error);
    if (res.emptyDerived) {
      return lratResult(
        true,
        checked,
        clauseDb.size,
        `UNSAT certificate independently verified in ${checked} LRAT step(s).`,
      );
    }
  }
  return lratResult(
    false,
    checked,
    clauseDb.size,
    "LRAT proof terminated without deriving the empty clause (⊥).",
  );
}

/** Audits a `lean4export` v3.0 wire stream for `#OPAQ`, forbidden axioms, and non-standard axioms. */
export function auditLeanExportStream(wireText: string): LeanExportAuditResult {
  const lines = wireText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const violations: string[] = [];
  const forbidden: string[] = [];
  const nonStandard: string[] = [];
  let opaqueMarkers = 0;
  let theoremCount = 0;
  for (const line of lines) {
    if (/#OPAQ(?:UE)?\b/.test(line)) {
      opaqueMarkers += 1;
      violations.push(`Opaque export marker detected: ${line.slice(0, 80)}`);
    }
    const axMatch = /^#AX\s+\S+\s+(\S+)/.exec(line);
    if (axMatch?.[1]) {
      const name = axMatch[1];
      if (FORBIDDEN_AXIOMS.has(name)) {
        forbidden.push(name);
        violations.push(`Forbidden axiom '${name}' present in exported proof cone.`);
      } else if (!STANDARD_AXIOMS.has(name)) {
        nonStandard.push(name);
        violations.push(`Non-standard axiom '${name}' declared in proof cone.`);
      }
    }
    if (/^#THM\b/.test(line)) theoremCount += 1;
  }
  if (lines.length === 0) violations.push("Empty lean4export wire stream.");
  return {
    schema: "lean4export-audit-1",
    passed: violations.length === 0,
    opaqueMarkers,
    forbiddenAxioms: forbidden,
    nonStandardAxioms: nonStandard,
    theoremCount,
    violations,
  };
}

/** Parses and validates JSON output from the independent Rust `dual-kernel-rs --self-test` binary. */
export function parseDualKernelSelfTestOutput(stdout: string): DualKernelSelfTestVerdict | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const total = typeof raw.total === "number" ? raw.total : 0;
    const tp = typeof raw.tp === "number" ? raw.tp : 0;
    const tn = typeof raw.tn === "number" ? raw.tn : 0;
    const fp = typeof raw.fp === "number" ? raw.fp : -1;
    const fn = typeof raw.fn === "number" ? raw.fn : -1;
    const sha256Kat = typeof raw.sha256_kat === "string" ? raw.sha256_kat : "FAIL";
    const passed = raw.PASS === true && sha256Kat === "PASS" && total >= 27 && fp === 0 && fn === 0;
    return {
      verifier: typeof raw.verifier === "string" ? raw.verifier : "unknown",
      zeroExternalCrates: raw.zero_external_crates === true,
      sha256Kat,
      total,
      tp,
      tn,
      fp,
      fn,
      passed,
    };
  } catch {
    return null;
  }
}
