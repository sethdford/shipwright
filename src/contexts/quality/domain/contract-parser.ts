/**
 * Shipwright v17.0 Pillar 5 (ADR-0042): Pure F1 Parsers for OpenAPI 3.x / Swagger 2.0,
 * JSON Schema, Protobuf (.proto), and ServiceContract IR.
 */
export interface ContractField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly repeated?: boolean;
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

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

function stripProtoComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
}

function stripNestedBraces(body: string): string {
  let flat = "";
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) flat += ch;
  }
  return flat;
}

const PROTO_MAP_RE =
  /^map\s*<\s*([a-zA-Z0-9_.]+)\s*,\s*([a-zA-Z0-9_.]+)\s*>\s+([a-zA-Z0-9_]+)\s*=\s*(\d+)\s*(?:\[[^\]]*\])?$/;
const PROTO_FIELD_RE =
  /^(?:(optional|repeated|required)\s+)?([a-zA-Z0-9_.]+)\s+([a-zA-Z0-9_]+)\s*=\s*(\d+)\s*(?:\[[^\]]*\])?$/;

function parseProtoFields(body: string): readonly ContractField[] {
  const fields: ContractField[] = [];
  for (const rawStmt of stripNestedBraces(body).split(";")) {
    const stmt = rawStmt.trim();
    if (!stmt || stmt.startsWith("reserved ") || stmt.startsWith("option ")) continue;
    const mm = PROTO_MAP_RE.exec(stmt);
    if (mm) {
      fields.push({
        name: mm[3] ?? "",
        type: `map<${mm[1] ?? "string"},${mm[2] ?? "string"}>`,
        required: false,
        repeated: true,
        wireTag: Number(mm[4] ?? 0),
      });
      continue;
    }
    const fm = PROTO_FIELD_RE.exec(stmt);
    if (fm) {
      fields.push({
        name: fm[3] ?? "",
        type: fm[2] ?? "string",
        required: fm[1] === "required",
        repeated: fm[1] === "repeated",
        wireTag: Number(fm[4] ?? 0),
      });
    }
  }
  return fields;
}

function collectProtoMessages(raw: string, prefix: string, out: ContractOperation[]): void {
  const re = /\bmessage\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match = re.exec(raw);
  while (match) {
    const msgName = prefix ? `${prefix}.${match[1]}` : (match[1] ?? "Message");
    let depth = 1;
    let i = match.index + match[0].length;
    const bodyStart = i;
    while (i < raw.length && depth > 0) {
      if (raw[i] === "{") depth++;
      else if (raw[i] === "}") depth--;
      i++;
    }
    if (depth !== 0) break;
    const body = raw.slice(bodyStart, i - 1);
    const fields = parseProtoFields(body);
    out.push({ name: msgName, requestFields: fields, responseFields: fields });
    collectProtoMessages(body, msgName, out);
    re.lastIndex = i;
    match = re.exec(raw);
  }
}

export function parseProtoContract(name: string, raw: string): ServiceContract | null {
  const cleaned = stripProtoComments(raw);
  const ops: ContractOperation[] = [];
  collectProtoMessages(cleaned, "", ops);
  if (ops.length === 0) return null;
  return { name, format: "proto", operations: ops };
}

function resolveRef(
  doc: Record<string, unknown>,
  schema: Record<string, unknown> | undefined,
  seen: Set<string>,
): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/") || seen.has(ref)) return schema;
  seen.add(ref);
  let cur: unknown = doc;
  for (const seg of ref.slice(2).split("/")) {
    const key = seg.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
  return resolveRef(doc, cur as Record<string, unknown>, seen);
}

function parseSchemaProps(
  doc: Record<string, unknown>,
  rawSchema: Record<string, unknown> | undefined,
): readonly ContractField[] {
  const schema = resolveRef(doc, rawSchema, new Set());
  if (!schema || typeof schema !== "object") return [];
  const reqSet = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const props =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  return Object.entries(props).map(([name, rawDef]) => {
    const def = resolveRef(doc, rawDef, new Set()) ?? rawDef ?? {};
    return {
      name,
      type: typeof def.type === "string" ? def.type : "any",
      required: reqSet.has(name),
      enumValues: Array.isArray(def.enum) ? def.enum.map(String) : undefined,
      min:
        typeof def.minimum === "number" && Number.isFinite(def.minimum) ? def.minimum : undefined,
      max:
        typeof def.maximum === "number" && Number.isFinite(def.maximum) ? def.maximum : undefined,
    };
  });
}

function extractMediaSchema(container: unknown): Record<string, unknown> | undefined {
  if (!container || typeof container !== "object" || Array.isArray(container)) return undefined;
  const obj = container as Record<string, unknown>;
  if (obj.schema && typeof obj.schema === "object") return obj.schema as Record<string, unknown>;
  const content = obj.content as Record<string, Record<string, unknown>> | undefined;
  if (!content || typeof content !== "object") return undefined;
  const jsonMedia = content["application/json"] ?? Object.values(content)[0];
  return jsonMedia && typeof jsonMedia.schema === "object"
    ? (jsonMedia.schema as Record<string, unknown>)
    : undefined;
}

function extractOpenApiRequestSchema(
  op: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (op.requestSchema && typeof op.requestSchema === "object") {
    return op.requestSchema as Record<string, unknown>;
  }
  const fromBody = extractMediaSchema(op.requestBody);
  if (fromBody) return fromBody;
  if (Array.isArray(op.parameters)) {
    const bodyParam = op.parameters.find(
      (p) => p && typeof p === "object" && (p as Record<string, unknown>).in === "body",
    ) as Record<string, unknown> | undefined;
    if (bodyParam?.schema && typeof bodyParam.schema === "object") {
      return bodyParam.schema as Record<string, unknown>;
    }
  }
  return undefined;
}

function extractOpenApiResponseSchema(
  op: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (op.responseSchema && typeof op.responseSchema === "object") {
    return op.responseSchema as Record<string, unknown>;
  }
  const resps = op.responses as Record<string, unknown> | undefined;
  if (!resps || typeof resps !== "object") return undefined;
  const target = resps["200"] ?? resps["201"] ?? resps["202"] ?? resps.default;
  return extractMediaSchema(target);
}

export function parseJsonContract(filePath: string, raw: string): ServiceContract | null {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as Record<string, unknown>;
  if (Array.isArray(doc.operations)) {
    return doc.operations.length > 0 ? (doc as unknown as ServiceContract) : null;
  }
  if (doc.paths && typeof doc.paths === "object" && !Array.isArray(doc.paths)) {
    const ops: ContractOperation[] = [];
    for (const [pathKey, methods] of Object.entries(doc.paths as Record<string, unknown>)) {
      if (!methods || typeof methods !== "object" || Array.isArray(methods)) continue;
      for (const [method, spec] of Object.entries(methods as Record<string, unknown>)) {
        if (!HTTP_METHODS.has(method.toLowerCase())) continue;
        if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
        const opObj = spec as Record<string, unknown>;
        ops.push({
          name: `${method.toUpperCase()} ${pathKey}`,
          requestFields: parseSchemaProps(doc, extractOpenApiRequestSchema(opObj)),
          responseFields: parseSchemaProps(doc, extractOpenApiResponseSchema(opObj)),
        });
      }
    }
    return ops.length > 0 ? { name: filePath, format: "openapi", operations: ops } : null;
  }
  const fields = parseSchemaProps(doc, doc);
  if (fields.length === 0) return null;
  return {
    name: filePath,
    format: "json-schema",
    operations: [{ name: "root", requestFields: fields, responseFields: fields }],
  };
}
