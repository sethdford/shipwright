/**
 * Pure F1 Zero-Dependency TypeScript Lexer for De Bruijn AST Canonicalization & Invariant Probes.
 * Strips comments/whitespace accurately while preserving strings, numeric literals, identifiers,
 * and multi-character operators (`===`, `!==`, `<=`, `>=`, `&&`, `||`, `=>`).
 */

export type TsTokKind = "id" | "num" | "str" | "op" | "punc";

export interface TsTok {
  readonly kind: TsTokKind;
  readonly val: string;
  readonly line: number;
}

const MULTI_OPS = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "=>", "??"];
const PUNCS = new Set(["(", ")", "{", "}", "[", "]", ",", ";", ":", "."]);

function readStringLit(src: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === quote) return i + 1;
    i += 1;
  }
  return src.length;
}

function skipComment(
  src: string,
  i: number,
): { readonly next: number; readonly lines: number } | null {
  if (src[i] === "/" && src[i + 1] === "/") {
    let j = i + 2;
    while (j < src.length && src[j] !== "\n") j += 1;
    return { next: j, lines: 0 };
  }
  if (src[i] === "/" && src[i + 1] === "*") {
    let j = i + 2;
    let lines = 0;
    while (j < src.length && !(src[j] === "*" && src[j + 1] === "/")) {
      if (src[j] === "\n") lines += 1;
      j += 1;
    }
    return { next: Math.min(src.length, j + 2), lines };
  }
  return null;
}

function readWordOrNum(
  src: string,
  i: number,
  line: number,
): { readonly tok: TsTok; readonly next: number } | null {
  const ch = src[i] ?? "";
  if (/[a-zA-Z_$]/.test(ch)) {
    let j = i + 1;
    while (j < src.length && /[a-zA-Z0-9_$]/.test(src[j] ?? "")) j += 1;
    return { tok: { kind: "id", val: src.slice(i, j), line }, next: j };
  }
  if (/[0-9]/.test(ch)) {
    let j = i + 1;
    while (j < src.length && /[0-9._]/.test(src[j] ?? "")) j += 1;
    const raw = src.slice(i, j).replaceAll("_", "");
    return { tok: { kind: "num", val: String(Number(raw)), line }, next: j };
  }
  return null;
}

function readOpOrPunc(
  src: string,
  i: number,
  line: number,
): { readonly tok: TsTok; readonly next: number } {
  const multi = MULTI_OPS.find((op) => src.startsWith(op, i));
  if (multi) return { tok: { kind: "op", val: multi, line }, next: i + multi.length };
  const ch = src[i] ?? "";
  return { tok: { kind: PUNCS.has(ch) ? "punc" : "op", val: ch, line }, next: i + 1 };
}

/** Tokenizes TypeScript source into a comment-free, line-numbered token stream (F1 pure). */
export function lexTypeScript(src: string): readonly TsTok[] {
  const out: TsTok[] = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const ch = src[i] ?? "";
    if (ch === "\n") {
      line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else {
      const cmt = skipComment(src, i);
      if (cmt) {
        i = cmt.next;
        line += cmt.lines;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        const end = readStringLit(src, i, ch);
        out.push({ kind: "str", val: src.slice(i + 1, Math.max(i + 1, end - 1)), line });
        i = end;
      } else {
        const next = readWordOrNum(src, i, line) ?? readOpOrPunc(src, i, line);
        out.push(next.tok);
        i = next.next;
      }
    }
  }
  return out;
}
