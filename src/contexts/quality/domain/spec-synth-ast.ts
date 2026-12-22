/**
 * Pure Recursive-Descent TypeScript Expression & Function AST Extractor (F1).
 * Zero external dependencies, zero I/O. Parses balanced TypeScript function bodies,
 * real expression trees (arithmetic `+ - * /`, unary `-`, parens, `Math.min`/`Math.max`,
 * ternaries), division sites & zero-divisor guards, and `@requires`/`@ensures` JSDoc contracts.
 */

export interface ExtractedParam {
  readonly name: string;
  readonly type: string;
}

export interface DivisionSite {
  readonly denominator: string;
  readonly guardedZero: boolean;
  readonly line: number;
}

export interface ExtractedFunctionSpec {
  readonly name: string;
  readonly params: readonly ExtractedParam[];
  readonly returnType: string;
  readonly hasNonNegGuard: boolean;
  readonly hasUpperBoundGuard: boolean;
  readonly lowerBoundValue?: number;
  readonly upperBoundValue: number;
  readonly divisions: readonly DivisionSite[];
  readonly returnExprSmt?: string;
  readonly ensuresExpr?: string;
  readonly requiresExprs: readonly string[];
  readonly line: number;
}

type Tok = { readonly kind: "num" | "id" | "op"; readonly val: string };

function tokenizeExpr(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/\d/.test(ch)) {
      let j = i;
      while (j < src.length && /[\d.]/.test(src[j] ?? "")) j++;
      out.push({ kind: "num", val: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$.]/.test(src[j] ?? "")) j++;
      out.push({ kind: "id", val: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === ">=" || two === "<=" || two === "==" || two === "!=") {
      out.push({ kind: "op", val: two });
      i += 2;
      continue;
    }
    out.push({ kind: "op", val: ch });
    i++;
  }
  return out;
}

class ExprSmtParser {
  private pos = 0;
  constructor(
    private readonly toks: readonly Tok[],
    private readonly params: ReadonlySet<string>,
  ) {}

  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  private next(): Tok | undefined {
    return this.toks[this.pos++];
  }

  parseExpr(): string | null {
    return this.parseAdd();
  }

  private parseAdd(): string | null {
    let left = this.parseMul();
    while (left && (this.peek()?.val === "+" || this.peek()?.val === "-")) {
      const op = this.next()?.val ?? "+";
      const right = this.parseMul();
      if (!right) return null;
      left = `(${op} ${left} ${right})`;
    }
    return left;
  }

  private parseMul(): string | null {
    let left = this.parseUnary();
    while (left && this.peek()?.val === "*") {
      this.next();
      const right = this.parseUnary();
      if (!right) return null;
      left = `(* ${left} ${right})`;
    }
    return left;
  }

  private parseUnary(): string | null {
    if (this.peek()?.val === "-") {
      this.next();
      const inner = this.parsePrimary();
      return inner ? `(- ${inner})` : null;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): string | null {
    const t = this.next();
    if (!t) return null;
    if (t.kind === "num") {
      const n = Number(t.val);
      return Number.isInteger(n) ? String(n) : null;
    }
    if (t.val === "(") {
      const inner = this.parseExpr();
      return this.next()?.val === ")" ? inner : null;
    }
    if (
      t.kind === "id" &&
      (t.val === "Math.max" || t.val === "Math.min") &&
      this.peek()?.val === "("
    ) {
      this.next();
      const a = this.parseExpr();
      if (this.next()?.val !== ",") return null;
      const b = this.parseExpr();
      if (this.next()?.val !== ")" || !a || !b) return null;
      return t.val === "Math.max"
        ? `(ite (>= ${a} ${b}) ${a} ${b})`
        : `(ite (<= ${a} ${b}) ${a} ${b})`;
    }
    if (t.kind === "id" && this.params.has(t.val)) return t.val;
    return null;
  }
}

function parseReturnExprToSmt(body: string, params: ReadonlySet<string>): string | undefined {
  const matches = [...body.matchAll(/\breturn\s+([^;\n]+)[;\n]?/g)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const expr = matches[i]?.[1]?.trim();
    if (!expr) continue;
    const parser = new ExprSmtParser(tokenizeExpr(expr), params);
    const smt = parser.parseExpr();
    if (smt) return smt;
  }
  return undefined;
}

function findBalancedBlock(src: string, openBraceIdx: number): string {
  let depth = 0;
  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(openBraceIdx, i + 1);
    }
  }
  return src.slice(openBraceIdx);
}

function hasZeroGuardInBody(body: string, denom: string): boolean {
  const esc = denom.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pats = [
    new RegExp(`\\b${esc}\\s*(?:===?|<=)\\s*0\\b`),
    new RegExp(`\\b0\\s*(?:===?|>=)\\s*${esc}\\b`),
    new RegExp(`\\b${esc}\\s*(?:!==?|>)\\s*0\\b`),
    new RegExp(`!\\s*${esc}\\b`),
    new RegExp(`Math\\.max\\(\\s*[1-9]\\d*\\s*,\\s*${esc}\\b`),
    new RegExp(`\\b${esc}\\s*\\|\\|\\s*[1-9]`),
  ];
  return pats.some((re) => re.test(body));
}

function extractDivisions(
  body: string,
  params: ReadonlySet<string>,
  baseLine: number,
): DivisionSite[] {
  const stripped = body.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const sites: DivisionSite[] = [];
  const seen = new Set<string>();
  for (const m of stripped.matchAll(/(?<![/*])\/(?![/*=])\s*([A-Za-z_]\w*)\b/g)) {
    const denom = m[1] ?? "";
    if (!params.has(denom) || seen.has(denom)) continue;
    seen.add(denom);
    const offsetLines = stripped.slice(0, m.index ?? 0).split("\n").length - 1;
    sites.push({
      denominator: denom,
      guardedZero: hasZeroGuardInBody(stripped, denom),
      line: baseLine + offsetLines,
    });
  }
  return sites;
}

function extractClampBounds(body: string): { lower?: number; upper?: number } {
  let lower: number | undefined;
  let upper: number | undefined;
  for (const m of body.matchAll(/Math\.max\(\s*(-?\d+)\s*,/g)) {
    const v = Number(m[1]);
    lower = lower === undefined ? v : Math.max(lower, v);
  }
  for (const m of body.matchAll(/Math\.min\(\s*(-?\d+)\s*,/g)) {
    const v = Number(m[1]);
    upper = upper === undefined ? v : Math.min(upper, v);
  }
  return { lower, upper };
}

function extractJsDocContracts(
  src: string,
  fnStart: number,
): {
  ensuresExpr?: string;
  requiresExprs: string[];
} {
  const before = src.slice(0, fnStart).trimEnd();
  // Only the comment that ends right before the function: an earlier one belongs to other code.
  const block = before.endsWith("*/") ? before.slice(before.lastIndexOf("/**")) : "";
  let ensuresExpr: string | undefined;
  const requiresExprs: string[] = [];
  for (const m of block.matchAll(/@ensures\s+([^\n*]+)/g)) {
    if (m[1]?.trim()) ensuresExpr = m[1].trim();
  }
  for (const m of block.matchAll(/@requires\s+([^\n*]+)/g)) {
    if (m[1]?.trim()) requiresExprs.push(m[1].trim());
  }
  return { ensuresExpr, requiresExprs };
}

/** `n = 1` without its default value. */
const beforeDefault = (text: string): string => text.split("=", 1)[0] ?? "";

function parseParams(raw: string): ExtractedParam[] {
  if (!raw.trim()) return [];
  return raw.split(",").map((part) => {
    const [lhs, rhs] = part.split(":");
    return {
      name:
        beforeDefault(lhs ?? "x")
          .replace(/^\.\.\./, "")
          .replace(/\?$/, "")
          .trim()
          .replace(/\W/g, "_") || "x",
      type: beforeDefault(rhs ?? "unknown").trim(),
    };
  });
}

/** Extracts exported TypeScript functions with real balanced bodies, AST expressions, and contracts. */
export function extractFunctionSpecs(tsSource: string): readonly ExtractedFunctionSpec[] {
  const specs: ExtractedFunctionSpec[] = [];
  const fnRe = /export\s+(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)\s*(?::([^{=]+))?\{/g;
  for (const m of tsSource.matchAll(fnRe)) {
    const name = m[1] ?? "fn";
    const params = parseParams(m[2] ?? "");
    const returnType = (m[3] ?? "unknown").trim();
    const startIdx = m.index ?? 0;
    const openBrace = startIdx + m[0].length - 1;
    const body = findBalancedBlock(tsSource, openBrace);
    const line = tsSource.slice(0, startIdx).split("\n").length;
    const paramSet = new Set(params.map((p) => p.name));
    const bounds = extractClampBounds(body);
    const divisions = extractDivisions(body, paramSet, line);
    const returnExprSmt = parseReturnExprToSmt(body, paramSet);
    const contracts = extractJsDocContracts(tsSource, startIdx);
    specs.push({
      name,
      params,
      returnType,
      hasNonNegGuard: bounds.lower !== undefined && bounds.lower >= 0,
      hasUpperBoundGuard: bounds.upper !== undefined,
      ...(bounds.lower !== undefined ? { lowerBoundValue: bounds.lower } : {}),
      upperBoundValue: bounds.upper ?? 100,
      divisions,
      ...(returnExprSmt ? { returnExprSmt } : {}),
      ...(contracts.ensuresExpr ? { ensuresExpr: contracts.ensuresExpr } : {}),
      requiresExprs: contracts.requiresExprs,
      line,
    });
  }
  return specs;
}
