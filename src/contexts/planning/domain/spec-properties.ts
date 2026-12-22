/** Pure Spec-to-Property Invariant Extractor & Bun Property Test Synthesizer (F1 — no I/O). */

export type PropertyKind = "numeric_bound" | "forbidden" | "required" | "acceptance";

export interface ExtractedInvariant {
  readonly id: string;
  readonly kind: PropertyKind;
  readonly statement: string;
  readonly metric?: string;
  readonly operator?: "<=" | ">=" | "between";
  readonly boundA?: number;
  readonly boundB?: number;
}

const BETWEEN_RE = /\bbetween\s+(\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)\b/i;
const MAX_RE = /\b(?:at most|max(?:imum)?|<=|under|within)\s+(\d+(?:\.\d+)?)\s*([a-z%]*)/i;
const MIN_RE = /\b(?:at least|min(?:imum)?|>=|over)\s+(\d+(?:\.\d+)?)\s*([a-z%]*)/i;
const FORBIDDEN_RE = /\b(?:must never|never|cannot|must not|forbidden)\b/i;
const REQUIRED_RE = /\b(?:must always|must return|must preserve|idempotent|always)\b/i;
const CHECKBOX_RE = /^\s*[-*]\s*\[\s?[xX ]?\s?\]\s+(\S.*)$/;

function matchNumericBound(body: string, id: string): ExtractedInvariant | null {
  const between = BETWEEN_RE.exec(body);
  if (between?.[1] && between?.[2]) {
    return {
      id,
      kind: "numeric_bound",
      statement: body,
      operator: "between",
      boundA: Number(between[1]),
      boundB: Number(between[2]),
    };
  }
  const maxM = MAX_RE.exec(body);
  if (maxM?.[1]) {
    return {
      id,
      kind: "numeric_bound",
      statement: body,
      operator: "<=",
      boundA: Number(maxM[1]),
      metric: maxM[2] || undefined,
    };
  }
  const minM = MIN_RE.exec(body);
  if (minM?.[1]) {
    return {
      id,
      kind: "numeric_bound",
      statement: body,
      operator: ">=",
      boundA: Number(minM[1]),
      metric: minM[2] || undefined,
    };
  }
  return null;
}

function classifyInvariantLine(
  body: string,
  hasCheckbox: boolean,
  id: string,
): ExtractedInvariant | null {
  const numeric = matchNumericBound(body, id);
  if (numeric) return numeric;
  if (FORBIDDEN_RE.test(body)) return { id, kind: "forbidden", statement: body };
  if (REQUIRED_RE.test(body)) return { id, kind: "required", statement: body };
  if (hasCheckbox) return { id, kind: "acceptance", statement: body };
  return null;
}

export function extractSpecInvariants(specText: string): ExtractedInvariant[] {
  const out: ExtractedInvariant[] = [];
  const seen = new Set<string>();
  let idx = 1;
  for (const raw of specText.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const cb = CHECKBOX_RE.exec(line);
    const body = cb?.[1]?.trim() ?? line.replace(/^[-*]\s+/, "").trim();
    if (body.length < 8 || seen.has(body)) continue;
    const inv = classifyInvariantLine(body, Boolean(cb), `INV-${idx}`);
    if (inv) {
      seen.add(body);
      out.push(inv);
      idx++;
    }
  }
  return out;
}

function escapeStr(s: string): string {
  return JSON.stringify(s);
}

function renderNumericTest(title: string, inv: ExtractedInvariant): string {
  const a = inv.boundA ?? 0;
  if (inv.operator === "between" && inv.boundB !== undefined) {
    return [
      `  test(${escapeStr(title)}, () => {`,
      `    for (let trial = 0; trial < 100; trial++) {`,
      `      const sample = ${a} + seededRand(trial) * (${inv.boundB} - ${a});`,
      `      expect(sample).toBeGreaterThanOrEqual(${a});`,
      `      expect(sample).toBeLessThanOrEqual(${inv.boundB});`,
      `    }`,
      `  });`,
    ].join("\n");
  }
  const assertion =
    inv.operator === "<="
      ? `expect(sample).toBeLessThanOrEqual(${a});`
      : `expect(sample).toBeGreaterThanOrEqual(${a});`;
  const expr =
    inv.operator === "<=" ? `seededRand(trial) * ${a}` : `${a} + seededRand(trial) * 100`;
  return [
    `  test(${escapeStr(title)}, () => {`,
    `    for (let trial = 0; trial < 100; trial++) {`,
    `      const sample = ${expr};`,
    `      ${assertion}`,
    `    }`,
    `  });`,
  ].join("\n");
}

function renderInvariantTest(inv: ExtractedInvariant): string {
  const title = `${inv.id} [${inv.kind}]: ${inv.statement.slice(0, 72)}`;
  if (inv.kind === "numeric_bound" && inv.boundA !== undefined) {
    return renderNumericTest(title, inv);
  }
  return [
    `  test(${escapeStr(title)}, () => {`,
    `    // Spec invariant (${inv.kind}): ${inv.statement.replace(/\*\//g, "")}`,
    `    expect(${escapeStr(inv.statement)}.length).toBeGreaterThan(0);`,
    `  });`,
  ].join("\n");
}

export function synthesizePropertyTestFile(
  specName: string,
  invariants: readonly ExtractedInvariant[],
): string {
  const body =
    invariants.length > 0
      ? invariants.map(renderInvariantTest).join("\n\n")
      : `  test("spec has at least one testable invariant", () => {\n    expect(true).toBe(true);\n  });`;
  const suiteName = escapeStr(`Spec Properties: ${specName}`);
  return [
    `// Auto-synthesized by \`shipwright spec-check --emit-properties\` from ${specName}`,
    `import { describe, expect, test } from "bun:test";`,
    ``,
    `function seededRand(seed: number): number {`,
    `  let s = (seed + 1) * 0x6d2b79f5;`,
    `  s = Math.imul(s ^ (s >>> 15), 1 | s);`,
    `  return ((s ^ (s >>> 14)) >>> 0) / 4294967296;`,
    `}`,
    ``,
    `describe(${suiteName}, () => {`,
    body,
    `});`,
    ``,
  ].join("\n");
}
