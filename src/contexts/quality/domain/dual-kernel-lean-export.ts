/**
 * Shipwright v13/v14 (ADR-0038 / ADR-0039): Pure F1 Lean4Export v3.0 wire-stream
 * definitional-cone & axiom auditor (resolves #NS/#NI name tables, #AX, #EC, #OPAQ).
 */

export interface LeanExportAuditResult {
  readonly schema: "lean4export-audit-1";
  readonly passed: boolean;
  readonly opaqueMarkers: number;
  readonly forbiddenAxioms: readonly string[];
  readonly nonStandardAxioms: readonly string[];
  readonly theoremCount: number;
  readonly violations: readonly string[];
}

const STANDARD_AXIOMS = new Set(["propext", "classical.choice", "quot.sound"]);
const FORBIDDEN_AXIOM_TAILS = new Set(["sorryax", "ofreducebool", "ofreducenat", "trustcompiler"]);

function recordExportName(line: string, names: Map<string, string>): void {
  const p = line.split(/\s+/);
  if ((p[1] === "#NS" || p[1] === "#NI") && p[0] && p[2] && p[3]) {
    const parent = names.get(p[2]) ?? "";
    const seg = p[1] === "#NS" ? p.slice(3).join(" ") : p[3];
    names.set(p[0], parent ? `${parent}.${seg}` : seg);
  }
}

function classifyAxiomName(
  rawName: string,
  forbidden: string[],
  nonStandard: string[],
  violations: string[],
  allowStandard: boolean,
): void {
  const lower = rawName.toLowerCase();
  const tail = lower.split(".").pop() ?? lower;
  if (FORBIDDEN_AXIOM_TAILS.has(lower) || FORBIDDEN_AXIOM_TAILS.has(tail)) {
    forbidden.push(rawName);
    violations.push(`Forbidden axiom '${rawName}' present in exported proof cone.`);
  } else if (allowStandard && !STANDARD_AXIOMS.has(lower)) {
    nonStandard.push(rawName);
    violations.push(`Non-standard axiom '${rawName}' declared in proof cone.`);
  }
}

function inspectAxLine(
  line: string,
  names: ReadonlyMap<string, string>,
  forbidden: string[],
  nonStandard: string[],
  violations: string[],
): void {
  const parts = line.split(/\s+/);
  const axIdx = parts.findIndex((p) => p.toUpperCase() === "#AX");
  const nameTok = parts[axIdx + 1];
  const resolved =
    nameTok && names.has(nameTok) ? names.get(nameTok) : (parts[axIdx + 2] ?? nameTok);
  if (!resolved) {
    violations.push(`Malformed #AX declaration: '${line.slice(0, 80)}'`);
    return;
  }
  classifyAxiomName(resolved, forbidden, nonStandard, violations, true);
}

/** Audits a `lean4export` v3.0 wire stream (resolves #NS/#NI, #AX, #EC forbidden refs, #OPAQ, and zero-theorem streams). */
export function auditLeanExportStream(wireText: string): LeanExportAuditResult {
  const lines = wireText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const names = new Map<string, string>();
  const violations: string[] = [];
  const forbidden: string[] = [];
  const nonStandard: string[] = [];
  let opaqueMarkers = 0;
  let theoremCount = 0;
  for (const line of lines) {
    recordExportName(line, names);
    if (/#OPAQ/i.test(line)) {
      opaqueMarkers += 1;
      violations.push(`Opaque export marker detected: ${line.slice(0, 80)}`);
    }
    if (/^(?:\d+\s+)?#AX\b/i.test(line))
      inspectAxLine(line, names, forbidden, nonStandard, violations);
    const ecMatch = line.match(/^\d+\s+#EC\s+(\d+)\b/i);
    if (ecMatch?.[1]) {
      const cname = names.get(ecMatch[1]);
      if (cname) classifyAxiomName(cname, forbidden, nonStandard, violations, false);
    }
    if (/^(?:\d+\s+)?#THM\b/i.test(line)) theoremCount += 1;
  }
  if (lines.length === 0) violations.push("Empty lean4export wire stream.");
  else if (theoremCount === 0) violations.push("lean4export stream declares zero #THM theorems.");
  return {
    schema: "lean4export-audit-1",
    passed: violations.length === 0,
    opaqueMarkers,
    forbiddenAxioms: [...new Set(forbidden)],
    nonStandardAxioms: [...new Set(nonStandard)],
    theoremCount,
    violations,
  };
}
