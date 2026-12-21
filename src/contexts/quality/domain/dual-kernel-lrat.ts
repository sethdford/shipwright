/**
 * Shipwright v13.0 Pillar 3 (ADR-0038): Independent LRAT Proof-Certificate Verifier &
 * Lean4Export Definitional-Cone Auditor (F1 pure domain).
 *
 * Red-team hardened (H8, H9):
 *  - Validates every literal in CNF and LRAT steps with `Number.isSafeInteger(lit) && lit !== 0`
 *    BEFORE checking tautology (defeats `[NaN, NaN]` and trailing invalid-literal bypasses).
 *  - Deduplicates literals per clause so valid DIMACS duplicate literals don't break unit detection.
 *  - Enforces strict `step.kind` and `Array.isArray(step.literals)` checks.
 *  - Audits `lean4export` lines regardless of ID prefix, arity, or casing; fails closed when
 *    `theoremCount === 0` or on `#OPAQ*` / forbidden axioms (`sorryAx`, `ofReduceBool`, `ofReduceNat`, `trustCompiler`).
 *  - Requires `zeroExternalCrates === true && tp + tn === total` in Rust dual-kernel self-test parsing.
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
  readonly cicTotal?: number;
  readonly cicTp?: number;
  readonly cicTn?: number;
  readonly cicFp?: number;
  readonly cicFn?: number;
  readonly passed: boolean;
}

const STANDARD_AXIOMS = new Set(["propext", "classical.choice", "quot.sound"]);
const FORBIDDEN_AXIOM_TAILS = new Set(["sorryax", "ofreducebool", "ofreducenat", "trustcompiler"]);

function validateLiterals(lits: readonly number[]): string | null {
  for (const lit of lits) {
    if (!Number.isSafeInteger(lit) || lit === 0) {
      return `Invalid literal '${String(lit)}' (must be non-zero safe integer).`;
    }
  }
  return null;
}

function checkRupStep(
  clauseDb: Map<number, readonly number[]>,
  candidateLiterals: readonly number[],
  hints: readonly number[],
): string | null {
  const litErr = validateLiterals(candidateLiterals);
  if (litErr) return litErr;
  const assignedTrue = new Set<number>();
  let tautology = false;
  for (const lit of candidateLiterals) {
    if (assignedTrue.has(lit)) tautology = true;
    assignedTrue.add(-lit);
  }
  if (tautology) return null;
  for (const hintId of hints) {
    if (!Number.isSafeInteger(hintId) || hintId <= 0) return `Invalid hint clause id #${hintId}.`;
    const hintClause = clauseDb.get(hintId);
    if (!hintClause) return `Hint clause #${hintId} does not exist or was deleted.`;
    let satisfied = false;
    const unassigned = new Set<number>();
    for (const lit of hintClause) {
      if (assignedTrue.has(lit)) {
        satisfied = true;
        break;
      }
      if (!assignedTrue.has(-lit)) unassigned.add(lit);
    }
    if (satisfied) continue;
    if (unassigned.size === 0) return null;
    if (unassigned.size === 1) {
      const [sole] = unassigned;
      if (sole !== undefined) assignedTrue.add(sole);
      continue;
    }
    return `Hint clause #${hintId} is not unit (${unassigned.size} unassigned literals).`;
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
  if (step.kind !== "add") {
    return { error: `Unknown LRAT step kind '${String(step.kind)}'.`, emptyDerived: false };
  }
  if (!Number.isSafeInteger(step.id) || step.id <= 0 || clauseDb.has(step.id)) {
    return { error: `Invalid or duplicate clause id #${step.id}.`, emptyDerived: false };
  }
  if (!Array.isArray(step.literals)) {
    return { error: `Step #${step.id} missing literals array.`, emptyDerived: false };
  }
  const err = checkRupStep(clauseDb, step.literals, step.hints);
  if (err) return { error: `Step #${step.id}: ${err}`, emptyDerived: false };
  clauseDb.set(step.id, [...new Set(step.literals)]);
  return { emptyDerived: step.literals.length === 0 };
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
    if (!Number.isSafeInteger(c.id) || c.id <= 0 || clauseDb.has(c.id)) {
      return lratResult(false, 0, clauseDb.size, `Malformed or duplicate CNF clause id #${c.id}.`);
    }
    const litErr = validateLiterals(c.literals);
    if (litErr) return lratResult(false, 0, clauseDb.size, `CNF clause #${c.id}: ${litErr}`);
    clauseDb.set(c.id, [...new Set(c.literals)]);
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

function inspectAxLine(
  line: string,
  forbidden: string[],
  nonStandard: string[],
  violations: string[],
): void {
  const parts = line.split(/\s+/);
  const axIdx = parts.findIndex((p) => p.toUpperCase() === "#AX");
  const rawName = parts[axIdx + 2] ?? parts[axIdx + 1];
  if (!rawName) {
    violations.push(`Malformed #AX declaration: '${line.slice(0, 80)}'`);
    return;
  }
  const lower = rawName.toLowerCase();
  const tail = lower.split(".").pop() ?? lower;
  if (FORBIDDEN_AXIOM_TAILS.has(lower) || FORBIDDEN_AXIOM_TAILS.has(tail)) {
    forbidden.push(rawName);
    violations.push(`Forbidden axiom '${rawName}' present in exported proof cone.`);
  } else if (!STANDARD_AXIOMS.has(lower)) {
    nonStandard.push(rawName);
    violations.push(`Non-standard axiom '${rawName}' declared in proof cone.`);
  }
}

/** Audits a `lean4export` v3.0 wire stream (handles ID prefixes, arity variants, casing, and zero-theorem streams). */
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
    if (/#OPAQ/i.test(line)) {
      opaqueMarkers += 1;
      violations.push(`Opaque export marker detected: ${line.slice(0, 80)}`);
    }
    if (/^(?:\d+\s+)?#AX\b/i.test(line)) inspectAxLine(line, forbidden, nonStandard, violations);
    if (/^(?:\d+\s+)?#THM\b/i.test(line)) theoremCount += 1;
  }
  if (lines.length === 0) violations.push("Empty lean4export wire stream.");
  else if (theoremCount === 0) violations.push("lean4export stream declares zero #THM theorems.");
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

function extractCicFields(raw: Record<string, unknown>): {
  readonly ok: boolean;
  readonly fields: Partial<DualKernelSelfTestVerdict>;
} {
  if (typeof raw.cic_total !== "number") return { ok: true, fields: {} };
  const cicTotal = raw.cic_total;
  const cicTp = typeof raw.cic_tp === "number" ? raw.cic_tp : 0;
  const cicTn = typeof raw.cic_tn === "number" ? raw.cic_tn : 0;
  const cicFp = typeof raw.cic_fp === "number" ? raw.cic_fp : -1;
  const cicFn = typeof raw.cic_fn === "number" ? raw.cic_fn : -1;
  const ok = cicTotal >= 12 && cicTp + cicTn === cicTotal && cicFp === 0 && cicFn === 0;
  return { ok, fields: { cicTotal, cicTp, cicTn, cicFp, cicFn } };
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
    const zeroExternalCrates = raw.zero_external_crates === true;
    const cic = extractCicFields(raw);
    const passed =
      raw.PASS === true &&
      zeroExternalCrates &&
      sha256Kat === "PASS" &&
      total >= 27 &&
      tp + tn === total &&
      fp === 0 &&
      fn === 0 &&
      cic.ok;
    return {
      verifier: typeof raw.verifier === "string" ? raw.verifier : "unknown",
      zeroExternalCrates,
      sha256Kat,
      total,
      tp,
      tn,
      fp,
      fn,
      ...cic.fields,
      passed,
    };
  } catch {
    return null;
  }
}
