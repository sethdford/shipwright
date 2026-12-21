/**
 * Shipwright v14.0 Pillar 2 (ADR-0039): Pure F1 Lean 4 Kernel Axiom Auditor & Proof Verifier.
 *
 * Parses real Lean 4 `#print axioms` output (including multi-line wrapped lists), rejects
 * `sorryAx`, `Lean.ofReduceBool`, `Lean.ofReduceNat`, `Lean.trustCompiler`, and any non-standard
 * axiom, and fails closed if zero theorems were audited or compiler stderr has errors.
 */

export interface LeanTheoremAxioms {
  readonly theorem: string;
  readonly axioms: readonly string[];
}

export interface LeanAuditReport {
  readonly schema: "lean-kernel-audit-1";
  readonly passed: boolean;
  readonly theoremsAudited: number;
  readonly constructiveTheorems: number;
  readonly theorems: readonly LeanTheoremAxioms[];
  readonly forbiddenAxioms: readonly string[];
  readonly nonStandardAxioms: readonly string[];
  readonly violations: readonly string[];
}

const STANDARD_LEAN_AXIOMS = new Set(["propext", "Classical.choice", "Quot.sound"]);
const FORBIDDEN_LEAN_AXIOMS = new Set([
  "sorryax",
  "lean.ofreducebool",
  "lean.ofreducenat",
  "lean.trustcompiler",
  "ofreducebool",
  "ofreducenat",
  "trustcompiler",
]);

/**
 * Parses Lean 4 `#print axioms` stdout (handling both single-line and multi-line wrapped
 * `[propext,\n Classical.choice,\n Quot.sound]` forms as well as `does not depend on any axioms`).
 */
export function parseLeanPrintAxiomsOutput(stdout: string): readonly LeanTheoremAxioms[] {
  const results: LeanTheoremAxioms[] = [];
  const normalized = stdout.replace(/\r\n/g, "\n");
  const entryRe =
    /'([^']+)'\s+(?:does not depend on any axioms|depends on axioms:\s*\[([^\]]*)\])/g;
  for (const match of normalized.matchAll(entryRe)) {
    const theorem = match[1]?.trim();
    if (!theorem) continue;
    const rawList = match[2];
    const axioms = rawList
      ? rawList
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    results.push({ theorem, axioms });
  }
  return results;
}

function classifyAxiom(
  theorem: string,
  axiom: string,
  forbidden: string[],
  nonStandard: string[],
  violations: string[],
): void {
  const lower = axiom.toLowerCase();
  const tail = lower.split(".").pop() ?? lower;
  if (FORBIDDEN_LEAN_AXIOMS.has(lower) || FORBIDDEN_LEAN_AXIOMS.has(tail)) {
    forbidden.push(axiom);
    violations.push(`Theorem '${theorem}' depends on forbidden axiom '${axiom}'.`);
  } else if (!STANDARD_LEAN_AXIOMS.has(axiom)) {
    nonStandard.push(axiom);
    violations.push(`Theorem '${theorem}' depends on non-standard axiom '${axiom}'.`);
  }
}

const FORBIDDEN_LEAN_SOURCE_RE =
  /(?:^|[\s([,])(#eval\b|IO\.println\b|IO\.print\b|implemented_by\b|extern\s+"|unsafe\s+(?:def|axiom|partial)\b)/;

/** Rejects spoofed `#eval` / `IO.println` / `unsafe` directives and option-injected filenames (#6, #7). */
export function validateLeanFileInput(filePath: string, sourceText: string): readonly string[] {
  const errs: string[] = [];
  if (
    !filePath ||
    filePath.startsWith("-") ||
    filePath.includes("\0") ||
    /(?:^|\/)\.\.(?:\/|$)/.test(filePath)
  ) {
    errs.push(`Unsafe Lean file path rejected: '${filePath}'`);
  }
  if (!filePath.endsWith(".lean")) {
    errs.push(`Lean target must have .lean extension: '${filePath}'`);
  }
  const match = sourceText.match(FORBIDDEN_LEAN_SOURCE_RE);
  if (match) {
    errs.push(
      `Forbidden directive '${match[1]}' in Lean proof file (stdout spoofing / unsafe escape blocked).`,
    );
  }
  return errs;
}

/** Audits parsed Lean 4 `#print axioms` output and compiler exit status (fail-closed). */
export function auditLeanAxiomOutput(
  stdout: string,
  exitCode: number,
  stderr = "",
): LeanAuditReport {
  const theorems = parseLeanPrintAxiomsOutput(stdout);
  const violations: string[] = [];
  const forbidden: string[] = [];
  const nonStandard: string[] = [];
  const combined = `${stdout}\n${stderr}`;

  if (exitCode !== 0) {
    violations.push(
      `Lean 4 kernel exited with code ${exitCode}: ${stderr.trim().slice(0, 200) || "typecheck error"}`,
    );
  }
  if (/declaration uses [`']sorry[`']/i.test(combined)) {
    violations.push("Lean 4 compiler warning: declaration uses 'sorry'.");
  }
  if (theorems.length === 0) {
    violations.push("Zero #print axioms theorem records verified (fail-closed).");
  }
  for (const entry of theorems) {
    for (const ax of entry.axioms) {
      classifyAxiom(entry.theorem, ax, forbidden, nonStandard, violations);
    }
  }
  const constructiveTheorems = theorems.filter((t) => t.axioms.length === 0).length;
  return {
    schema: "lean-kernel-audit-1",
    passed: exitCode === 0 && violations.length === 0 && theorems.length > 0,
    theoremsAudited: theorems.length,
    constructiveTheorems,
    theorems,
    forbiddenAxioms: [...new Set(forbidden)],
    nonStandardAxioms: [...new Set(nonStandard)],
    violations,
  };
}
