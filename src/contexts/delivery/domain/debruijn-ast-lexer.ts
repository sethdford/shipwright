/**
 * Pure F1 Zero-Dependency TypeScript Lexer for De Bruijn AST Canonicalization & Invariant Probes.
 *
 * Red-team hardened (C6, H11):
 *  - Contextually scans regex literals (`/pattern/flags`) so `/'/` never desyncs into a string literal.
 *  - Lexes `${ ... }` expressions inside template literals so code inside backticks stays visible.
 *  - Tracks line numbers accurately across multiline strings, templates, and block comments.
 *  - Optionally collects raw comment lines (`lexTypeScriptWithComments`) so `@ts-ignore` checks
 *    never false-positive on string literals.
 */

export type TsTokKind = "id" | "num" | "str" | "op" | "punc";

export interface TsTok {
  readonly kind: TsTokKind;
  readonly val: string;
  readonly line: number;
}

export interface TsComment {
  readonly text: string;
  readonly line: number;
}

const MULTI_OPS = [
  "===",
  "!==",
  "||=",
  "&&=",
  "??=",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "=>",
  "??",
];
const PUNCS = new Set(["(", ")", "{", "}", "[", "]", ",", ";", ":", ".", "?"]);
const REGEX_BEFORE_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
]);

function canStartRegex(prev: TsTok | undefined): boolean {
  if (!prev) return true;
  if (prev.kind === "op") return true;
  if (prev.kind === "punc") return prev.val !== ")" && prev.val !== "]" && prev.val !== "}";
  return prev.kind === "id" && REGEX_BEFORE_KEYWORDS.has(prev.val);
}

function readRegexLit(src: string, start: number): { readonly next: number; readonly val: string } {
  let i = start + 1;
  let inClass = false;
  while (i < src.length && src[i] !== "\n") {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i += 1;
      while (i < src.length && /[a-z]/i.test(src[i] ?? "")) i += 1;
      return { next: i, val: src.slice(start, i) };
    }
    i += 1;
  }
  return { next: start + 1, val: "/" };
}

function readQuotedString(
  src: string,
  start: number,
  quote: string,
): { readonly next: number; readonly lines: number } {
  let i = start + 1;
  let lines = 0;
  while (i < src.length) {
    if (src[i] === "\\") {
      if (src[i + 1] === "\n") lines += 1;
      i += 2;
      continue;
    }
    if (src[i] === "\n") lines += 1;
    if (src[i] === quote) return { next: i + 1, lines };
    i += 1;
  }
  return { next: src.length, lines };
}

function readComment(
  src: string,
  i: number,
): { readonly next: number; readonly lines: number; readonly text: string } | null {
  if (src[i] === "/" && src[i + 1] === "/") {
    let j = i + 2;
    while (j < src.length && src[j] !== "\n") j += 1;
    return { next: j, lines: 0, text: src.slice(i, j) };
  }
  if (src[i] === "/" && src[i + 1] === "*") {
    let j = i + 2;
    let lines = 0;
    while (j < src.length && !(src[j] === "*" && src[j + 1] === "/")) {
      if (src[j] === "\n") lines += 1;
      j += 1;
    }
    const end = Math.min(src.length, j + 2);
    return { next: end, lines, text: src.slice(i, end) };
  }
  return null;
}

function findTemplateExprEnd(src: string, start: number): number {
  let depth = 1;
  let j = start;
  while (j < src.length && depth > 0) {
    if (src[j] === "{") depth += 1;
    else if (src[j] === "}") depth -= 1;
    j += 1;
  }
  return j;
}

function readTemplateLiteral(
  src: string,
  start: number,
  startLine: number,
  out: TsTok[],
  comments: TsComment[],
): { readonly next: number; readonly line: number } {
  let i = start + 1;
  let line = startLine;
  let chunkStart = i;
  while (i < src.length) {
    if (src[i] === "\\") {
      if (src[i + 1] === "\n") line += 1;
      i += 2;
    } else if (src[i] === "`") {
      out.push({ kind: "str", val: src.slice(chunkStart, i), line: startLine });
      return { next: i + 1, line };
    } else if (src[i] === "$" && src[i + 1] === "{") {
      out.push({ kind: "str", val: src.slice(chunkStart, i), line: startLine });
      const end = findTemplateExprEnd(src, i + 2);
      const inner = lexTypeScriptWithComments(src.slice(i + 2, Math.max(i + 2, end - 1)), line);
      out.push(...inner.tokens);
      comments.push(...inner.comments);
      line = inner.endLine;
      i = end;
      chunkStart = i;
    } else {
      if (src[i] === "\n") line += 1;
      i += 1;
    }
  }
  return { next: src.length, line };
}

function readWordNumOrOp(
  src: string,
  i: number,
  line: number,
  prev: TsTok | undefined,
): { readonly tok: TsTok; readonly next: number } {
  const ch = src[i] ?? "";
  if (ch === "/" && canStartRegex(prev)) {
    const rx = readRegexLit(src, i);
    return { tok: { kind: "str", val: `RE:${rx.val}`, line }, next: rx.next };
  }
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
  const multi = MULTI_OPS.find((op) => src.startsWith(op, i));
  if (multi) return { tok: { kind: "op", val: multi, line }, next: i + multi.length };
  return { tok: { kind: PUNCS.has(ch) ? "punc" : "op", val: ch, line }, next: i + 1 };
}

export interface LexResult {
  readonly tokens: readonly TsTok[];
  readonly comments: readonly TsComment[];
  readonly endLine: number;
}

function stepLexer(
  src: string,
  i: number,
  line: number,
  tokens: TsTok[],
  comments: TsComment[],
): { readonly next: number; readonly line: number } {
  const ch = src[i] ?? "";
  const cmt = readComment(src, i);
  if (cmt) {
    comments.push({ text: cmt.text, line });
    return { next: cmt.next, line: line + cmt.lines };
  }
  if (ch === '"' || ch === "'") {
    const s = readQuotedString(src, i, ch);
    tokens.push({ kind: "str", val: src.slice(i + 1, Math.max(i + 1, s.next - 1)), line });
    return { next: s.next, line: line + s.lines };
  }
  if (ch === "`") return readTemplateLiteral(src, i, line, tokens, comments);
  const item = readWordNumOrOp(src, i, line, tokens[tokens.length - 1]);
  tokens.push(item.tok);
  return { next: item.next, line };
}

/** Tokenizes TypeScript source while also returning extracted comments and final line number. */
export function lexTypeScriptWithComments(src: string, initialLine = 1): LexResult {
  const tokens: TsTok[] = [];
  const comments: TsComment[] = [];
  let i = 0;
  let line = initialLine;
  while (i < src.length) {
    const ch = src[i] ?? "";
    if (ch === "\n") {
      line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else {
      const res = stepLexer(src, i, line, tokens, comments);
      i = res.next;
      line = res.line;
    }
  }
  return { tokens, comments, endLine: line };
}

/** Tokenizes TypeScript source into a comment-free, line-numbered token stream (F1 pure). */
export function lexTypeScript(src: string): readonly TsTok[] {
  return lexTypeScriptWithComments(src).tokens;
}
