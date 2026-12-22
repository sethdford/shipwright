/**
 * Shipwright v17.0 Pillar 5 (ADR-0042): Pure F1 Formal API / Wire-Protocol &
 * Liskov Behavioral Compatibility Prover (OpenAPI, JSON Schema, Protobuf -> Z3 QF_LIA).
 *
 * Proves structural backward compatibility (no removed endpoints/response fields,
 * no newly-required request fields, immutable Protobuf wire tags/types, no removed
 * enum values) AND behavioral Liskov substitutability via Z3 QF_LIA:
 *   - Precondition weakening: base_req_range(x) => head_req_range(x)
 *   - Postcondition strengthening: head_resp_range(y) => base_resp_range(y)
 */

import {
  type ContractField,
  type ContractOperation,
  parseJsonContract,
  parseProtoContract,
  type ServiceContract,
} from "./contract-parser";

export type { ContractField, ContractOperation, ServiceContract };

export interface ContractAuditResult {
  readonly structurallyCompatible: boolean;
  readonly violations: readonly string[];
  readonly smt2: string;
  readonly checkedOperations: number;
}

const SCALE = 10_000;

/** Parses OpenAPI JSON, JSON Schema, Protobuf (.proto), or ServiceContract IR (fail-closed on empty). */
export function parseServiceContractText(filePath: string, raw: string): ServiceContract | null {
  try {
    if (filePath.toLowerCase().endsWith(".proto")) return parseProtoContract(filePath, raw);
    return parseJsonContract(filePath, raw);
  } catch {
    return null;
  }
}

function smtInt(n: number): string {
  const scaled = Math.round(n * SCALE);
  return scaled < 0 ? `(- ${Math.abs(scaled)})` : String(scaled);
}

function sanitizeSym(prefix: string, opName: string, fieldName: string, idx: number): string {
  const opClean = opName.replace(/\W/g, "_").slice(0, 32);
  const fClean = fieldName.replace(/\W/g, "_").slice(0, 32);
  return `${prefix}_${opClean}_${fClean}_${idx}`;
}

function checkBoundsValidity(label: string, f: ContractField, violations: string[]): boolean {
  if (f.min !== undefined && !Number.isFinite(f.min)) {
    violations.push(`${label}: non-finite min bound.`);
    return false;
  }
  if (f.max !== undefined && !Number.isFinite(f.max)) {
    violations.push(`${label}: non-finite max bound.`);
    return false;
  }
  if (f.min !== undefined && f.max !== undefined && f.min > f.max) {
    violations.push(`${label}: inverted range min (${f.min}) > max (${f.max}).`);
    return false;
  }
  return true;
}

function rangeExpr(sym: string, min: number | undefined, max: number | undefined): string {
  const parts: string[] = [];
  if (min !== undefined) parts.push(`(>= ${sym} ${smtInt(min)})`);
  if (max !== undefined) parts.push(`(<= ${sym} ${smtInt(max)})`);
  if (parts.length === 0) return "true";
  return parts.length === 1 ? (parts[0] ?? "true") : `(and ${parts.join(" ")})`;
}

function checkEnums(
  opName: string,
  dir: "request" | "response",
  bf: ContractField,
  hf: ContractField,
  violations: string[],
): void {
  if (dir === "request") {
    if (bf.enumValues && hf.enumValues) {
      const hSet = new Set(hf.enumValues);
      for (const val of bf.enumValues) {
        if (!hSet.has(val))
          violations.push(`${opName} request.${bf.name}: enum value '${val}' removed.`);
      }
    } else if (!bf.enumValues && hf.enumValues) {
      violations.push(`${opName} request.${bf.name}: tightened unbounded domain to enum.`);
    }
    return;
  }
  if (bf.enumValues && hf.enumValues) {
    const bSet = new Set(bf.enumValues);
    for (const val of hf.enumValues) {
      if (!bSet.has(val)) {
        violations.push(`${opName} response.${bf.name}: new enum value '${val}' breaks callers.`);
      }
    }
  } else if (bf.enumValues && !hf.enumValues) {
    violations.push(`${opName} response.${bf.name}: widened enum response to unbounded domain.`);
  }
}

function checkFieldPair(
  opName: string,
  dir: "request" | "response",
  bf: ContractField,
  hf: ContractField,
  violations: string[],
): void {
  if (bf.type !== hf.type) {
    violations.push(`${opName} ${dir}.${bf.name}: type changed ${bf.type} -> ${hf.type}.`);
  }
  if (Boolean(bf.repeated) !== Boolean(hf.repeated)) {
    violations.push(`${opName} ${dir}.${bf.name}: repeated cardinality changed (wire break).`);
  }
  if (bf.wireTag !== undefined && hf.wireTag !== bf.wireTag) {
    violations.push(
      `${opName} ${dir}.${bf.name}: wire tag changed ${bf.wireTag} -> ${hf.wireTag}.`,
    );
  }
  checkEnums(opName, dir, bf, hf, violations);
}

interface SmtCollector {
  readonly decls: string[];
  readonly badPreds: string[];
  counter: number;
}

function emitRangeObligation(
  dir: "request" | "response",
  opName: string,
  bf: ContractField,
  hf: ContractField,
  violations: string[],
  smt: SmtCollector,
): void {
  const hasAny =
    bf.min !== undefined || bf.max !== undefined || hf.min !== undefined || hf.max !== undefined;
  if (!hasAny) return;
  const okBase = checkBoundsValidity(`${opName} base.${dir}.${bf.name}`, bf, violations);
  const okHead = checkBoundsValidity(`${opName} head.${dir}.${hf.name}`, hf, violations);
  if (!okBase || !okHead) return;
  const sym = sanitizeSym(dir === "request" ? "req" : "resp", opName, bf.name, smt.counter++);
  smt.decls.push(`(declare-const ${sym} Int)`);
  const baseR = rangeExpr(sym, bf.min, bf.max);
  const headR = rangeExpr(sym, hf.min, hf.max);
  const bad = dir === "request" ? `(and ${baseR} (not ${headR}))` : `(and ${headR} (not ${baseR}))`;
  smt.badPreds.push(bad);
}

function checkRequestFields(
  baseOp: ContractOperation,
  headOp: ContractOperation,
  violations: string[],
  smt: SmtCollector,
): void {
  const headReq = new Map(headOp.requestFields.map((f) => [f.name, f]));
  const baseReq = new Map(baseOp.requestFields.map((f) => [f.name, f]));
  for (const hf of headOp.requestFields) {
    const bf = baseReq.get(hf.name);
    if (!bf && hf.required) {
      violations.push(`${baseOp.name}: newly required request field '${hf.name}' breaks callers.`);
    }
    if (bf && !bf.required && hf.required) {
      violations.push(`${baseOp.name}: optional request field '${hf.name}' became required.`);
    }
  }
  for (const bf of baseOp.requestFields) {
    const hf = headReq.get(bf.name);
    if (!hf) {
      violations.push(`${baseOp.name}: request field '${bf.name}' removed.`);
      continue;
    }
    checkFieldPair(baseOp.name, "request", bf, hf, violations);
    emitRangeObligation("request", baseOp.name, bf, hf, violations, smt);
  }
}

function checkResponseFields(
  baseOp: ContractOperation,
  headOp: ContractOperation,
  violations: string[],
  smt: SmtCollector,
): void {
  const headResp = new Map(headOp.responseFields.map((f) => [f.name, f]));
  for (const bf of baseOp.responseFields) {
    const hf = headResp.get(bf.name);
    if (!hf) {
      violations.push(`${baseOp.name}: response field '${bf.name}' removed.`);
      continue;
    }
    if (bf.required && !hf.required) {
      violations.push(`${baseOp.name}: required response field '${bf.name}' became optional.`);
    }
    checkFieldPair(baseOp.name, "response", bf, hf, violations);
    emitRangeObligation("response", baseOp.name, bf, hf, violations, smt);
  }
}

function disjFor(smt: SmtCollector) {
  if (smt.badPreds.length === 0) return "false";
  if (smt.badPreds.length === 1) return smt.badPreds[0];
  return `(or ${smt.badPreds.join(" ")})`;
}

/** Audits structural & Liskov behavioral compatibility and compiles disjoined Z3 QF_LIA SMT-LIB2. */
export function auditContractEvolution(
  base: ServiceContract,
  head: ServiceContract,
): ContractAuditResult {
  const violations: string[] = [];
  const smt: SmtCollector = { decls: [], badPreds: [], counter: 0 };
  if (!Array.isArray(base.operations) || base.operations.length === 0) {
    violations.push("Base contract declares zero operations.");
  }
  if (!Array.isArray(head.operations) || head.operations.length === 0) {
    violations.push("Head contract declares zero operations.");
  }
  const headOps = new Map((head.operations ?? []).map((o) => [o.name, o]));
  for (const baseOp of base.operations ?? []) {
    const headOp = headOps.get(baseOp.name);
    if (!headOp) {
      violations.push(`Operation '${baseOp.name}' was removed.`);
      continue;
    }
    checkRequestFields(baseOp, headOp, violations, smt);
    checkResponseFields(baseOp, headOp, violations, smt);
  }
  const disj = disjFor(smt);
  const smt2 = ["(set-logic QF_LIA)", ...smt.decls, `(assert ${disj})`, "(check-sat)", ""].join(
    "\n",
  );
  return {
    structurallyCompatible: violations.length === 0,
    violations,
    smt2,
    checkedOperations: base.operations?.length ?? 0,
  };
}
