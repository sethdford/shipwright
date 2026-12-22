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

export interface ContractField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly wireTag?: number;
  readonly enumValues?: readonly string[];
  readonly min?: number;
  readonly max?: number;
}

export interface ContractOperation {
  readonly name: string;
  readonly requestFields: readonly ContractField[];
  readonly responseFields: readonly ContractField[];
}

export interface ServiceContract {
  readonly name: string;
  readonly format: "openapi" | "json-schema" | "proto" | "ir";
  readonly operations: readonly ContractOperation[];
}

export interface ContractAuditResult {
  readonly structurallyCompatible: boolean;
  readonly violations: readonly string[];
  readonly smt2: string;
  readonly checkedOperations: number;
}

function parseProtoMessages(name: string, raw: string): ServiceContract {
  const ops: ContractOperation[] = [];
  const msgRe = /message\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\}/g;
  for (const m of raw.matchAll(msgRe)) {
    const msgName = m[1] ?? "Message";
    const body = m[2] ?? "";
    const fields: ContractField[] = [];
    const fieldRe =
      /^\s*(?:(optional|repeated|required)\s+)?([a-zA-Z0-9_.]+)\s+([a-zA-Z0-9_]+)\s*=\s*(\d+)\s*;/gm;
    for (const fm of body.matchAll(fieldRe)) {
      fields.push({
        name: fm[3] ?? "",
        type: fm[2] ?? "string",
        required: fm[1] === "required",
        wireTag: Number(fm[4] ?? 0),
      });
    }
    ops.push({ name: msgName, requestFields: fields, responseFields: fields });
  }
  return { name, format: "proto", operations: ops };
}

function parseSchemaProps(schema: Record<string, unknown> | undefined): readonly ContractField[] {
  if (!schema || typeof schema !== "object") return [];
  const reqSet = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  return Object.entries(props).map(([name, def]) => ({
    name,
    type: typeof def.type === "string" ? def.type : "any",
    required: reqSet.has(name),
    enumValues: Array.isArray(def.enum) ? (def.enum as string[]).map(String) : undefined,
    min: typeof def.minimum === "number" ? Math.trunc(def.minimum) : undefined,
    max: typeof def.maximum === "number" ? Math.trunc(def.maximum) : undefined,
  }));
}

function parseJsonContract(filePath: string, raw: string): ServiceContract {
  const doc = JSON.parse(raw) as Record<string, unknown>;
  if (Array.isArray(doc.operations)) return doc as unknown as ServiceContract;
  if (doc.paths && typeof doc.paths === "object") {
    const ops: ContractOperation[] = [];
    for (const [pathKey, methods] of Object.entries(
      doc.paths as Record<string, Record<string, unknown>>,
    )) {
      for (const [method, spec] of Object.entries(methods ?? {})) {
        const op = spec as {
          requestSchema?: Record<string, unknown>;
          responseSchema?: Record<string, unknown>;
        };
        ops.push({
          name: `${method.toUpperCase()} ${pathKey}`,
          requestFields: parseSchemaProps(op.requestSchema),
          responseFields: parseSchemaProps(op.responseSchema),
        });
      }
    }
    return { name: filePath, format: "openapi", operations: ops };
  }
  const fields = parseSchemaProps(doc);
  return {
    name: filePath,
    format: "json-schema",
    operations: [{ name: "root", requestFields: fields, responseFields: fields }],
  };
}

/** Parses OpenAPI JSON, JSON Schema, Protobuf (.proto), or ServiceContract IR. */
export function parseServiceContractText(filePath: string, raw: string): ServiceContract | null {
  try {
    if (filePath.toLowerCase().endsWith(".proto")) return parseProtoMessages(filePath, raw);
    return parseJsonContract(filePath, raw);
  } catch {
    return null;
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
  if (bf.wireTag !== undefined && hf.wireTag !== bf.wireTag) {
    violations.push(
      `${opName} ${dir}.${bf.name}: wire tag changed ${bf.wireTag} -> ${hf.wireTag}.`,
    );
  }
  if (bf.enumValues && hf.enumValues) {
    const hSet = new Set(hf.enumValues);
    for (const val of bf.enumValues) {
      if (!hSet.has(val))
        violations.push(`${opName} ${dir}.${bf.name}: enum value '${val}' removed.`);
    }
  }
}

function checkRequestFields(
  baseOp: ContractOperation,
  headOp: ContractOperation,
  violations: string[],
  smtNegations: string[],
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
    if (
      bf.min !== undefined &&
      bf.max !== undefined &&
      hf.min !== undefined &&
      hf.max !== undefined
    ) {
      const sym = `req_${baseOp.name.replace(/[^a-zA-Z0-9]/g, "_")}_${bf.name}`;
      smtNegations.push(
        `(declare-const ${sym} Int)\n(assert (and (>= ${sym} ${bf.min}) (<= ${sym} ${bf.max}) (not (and (>= ${sym} ${hf.min}) (<= ${sym} ${hf.max})))))`,
      );
    }
  }
}

function checkResponseFields(
  baseOp: ContractOperation,
  headOp: ContractOperation,
  violations: string[],
  smtNegations: string[],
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
    if (
      bf.min !== undefined &&
      bf.max !== undefined &&
      hf.min !== undefined &&
      hf.max !== undefined
    ) {
      const sym = `resp_${baseOp.name.replace(/[^a-zA-Z0-9]/g, "_")}_${bf.name}`;
      smtNegations.push(
        `(declare-const ${sym} Int)\n(assert (and (>= ${sym} ${hf.min}) (<= ${sym} ${hf.max}) (not (and (>= ${sym} ${bf.min}) (<= ${sym} ${bf.max})))))`,
      );
    }
  }
}

function checkOperationFields(
  baseOp: ContractOperation,
  headOp: ContractOperation,
  violations: string[],
  smtNegations: string[],
): void {
  checkRequestFields(baseOp, headOp, violations, smtNegations);
  checkResponseFields(baseOp, headOp, violations, smtNegations);
}

/** Audits structural & Liskov behavioral compatibility and compiles Z3 QF_LIA SMT-LIB2. */
export function auditContractEvolution(
  base: ServiceContract,
  head: ServiceContract,
): ContractAuditResult {
  const violations: string[] = [];
  const smtChecks: string[] = [];
  const headOps = new Map(head.operations.map((o) => [o.name, o]));
  for (const baseOp of base.operations) {
    const headOp = headOps.get(baseOp.name);
    if (!headOp) {
      violations.push(`Operation '${baseOp.name}' was removed.`);
      continue;
    }
    checkOperationFields(baseOp, headOp, violations, smtChecks);
  }
  const smt2 =
    smtChecks.length > 0
      ? ["(set-logic QF_LIA)", ...smtChecks, "(check-sat)", ""].join("\n")
      : "(set-logic QF_LIA)\n(assert false)\n(check-sat)\n";
  return {
    structurallyCompatible: violations.length === 0,
    violations,
    smt2,
    checkedOperations: base.operations.length,
  };
}
