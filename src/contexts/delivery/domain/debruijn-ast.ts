/**
 * Shipwright v13.0 Pillar 4a (ADR-0038): Pure F1 De Bruijn Pre-Order AST Alpha-Canonicalizer &
 * Pure Local Helper-Extraction Beta-Reducer (zero runtime dependencies).
 */
import {
  AST_KEYWORDS,
  extractPureHelpers,
  findMatchingTok,
  inlineHelpersPass,
} from "./debruijn-ast-helpers";
import { lexTypeScript, type TsTok } from "./debruijn-ast-lexer";

export interface CanonicalAstResult {
  readonly tokens: readonly string[];
  readonly signature: string;
  readonly inlinedHelpers: readonly string[];
}

export interface DecisionSurfaceAstDiff {
  readonly schema: "debruijn-ast-diff-1";
  readonly alphaEquivalent: boolean;
  readonly isBenignRefactor: boolean;
  readonly jaccardSimilarity: number;
  readonly inlinedBefore: readonly string[];
  readonly inlinedAfter: readonly string[];
  readonly reason: string;
}

const TYPE_KEYWORDS = new Set(
  "number string boolean void unknown any never object symbol bigint".split(" "),
);

function stripTypeAnnotations(toks: readonly TsTok[]): readonly TsTok[] {
  const out: TsTok[] = [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    if (t.val === "export" || t.val === ";") {
      i += 1;
      continue;
    }
    if (t.val === "as" && toks[i + 1]?.kind === "id") {
      i += 2;
      continue;
    }
    if (t.val === ":" && toks[i + 1]?.kind === "id" && TYPE_KEYWORDS.has(toks[i + 1]?.val ?? "")) {
      const prev = out[out.length - 1];
      const nextAfter = toks[i + 2];
      const isDeclOrReturn =
        prev?.val === ")" ||
        (prev?.kind === "id" &&
          (nextAfter?.val === "," || nextAfter?.val === ")" || nextAfter?.val === "="));
      if (isDeclOrReturn) {
        i += 2;
        while (toks[i]?.val === "[" && toks[i + 1]?.val === "]") i += 2;
        continue;
      }
    }
    out.push(t);
    i += 1;
  }
  return out;
}

const CMP_OPS = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!="]);
const LOGIC_OPS = new Set(["&&", "||"]);

function isRedundantParenGroup(
  inner: readonly TsTok[],
  prev: TsTok | undefined,
  after: TsTok | undefined,
): boolean {
  const innerOps = inner.filter((x) => x.kind === "op");
  if (innerOps.length === 0) return true;
  if (prev?.kind !== "op" && after?.kind !== "op") return true;
  if (prev?.val === "=" && after?.kind !== "op") return true;
  if (prev?.val === "(" && after?.val === ")") return true;
  const allCmp = innerOps.every((x) => CMP_OPS.has(x.val));
  const outerLogicOnly =
    (prev?.kind !== "op" || LOGIC_OPS.has(prev.val)) &&
    (after?.kind !== "op" || LOGIC_OPS.has(after.val));
  return allCmp && outerLogicOnly;
}

function unwrapRedundantParens(toks: readonly TsTok[]): readonly TsTok[] {
  const out: TsTok[] = [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    const prev = out[out.length - 1];
    const isCallOrCond =
      prev?.kind === "id" &&
      (prev.val === "if" || prev.val === "while" || !AST_KEYWORDS.has(prev.val));
    if (t.val === "(" && !isCallOrCond) {
      const close = findMatchingTok(toks, i, "(", ")");
      const inner = unwrapRedundantParens(toks.slice(i + 1, close));
      if (isRedundantParenGroup(inner, prev, toks[close + 1])) {
        out.push(...inner);
        i = close + 1;
        continue;
      }
    }
    out.push(t);
    i += 1;
  }
  return out;
}

function alphaNormalize(toks: readonly TsTok[]): readonly string[] {
  const scope = new Map<string, string>();
  const out: string[] = [];
  const bind = (name: string): string => {
    const prev = scope.get(name);
    if (prev) return prev;
    const idx = `$${scope.size}`;
    scope.set(name, idx);
    return idx;
  };
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    const next = toks[i + 1];
    if (t.val === "function" && next?.kind === "id") {
      out.push("FN");
      i += 2;
      while (i < toks.length && toks[i]?.val !== "{") {
        const pt = toks[i];
        if (pt && pt.kind === "id" && !AST_KEYWORDS.has(pt.val)) out.push(bind(pt.val));
        i += 1;
      }
      continue;
    }
    if ((t.val === "const" || t.val === "let" || t.val === "var") && next?.kind === "id") {
      out.push("VAR", bind(next.val));
      i += 2;
      continue;
    }
    if (t.kind === "id") {
      out.push(AST_KEYWORDS.has(t.val) ? `KW:${t.val}` : (scope.get(t.val) ?? `ID:${t.val}`));
    } else if (t.kind === "num") out.push(`NUM:${t.val}`);
    else if (t.kind === "str") out.push(`STR:${t.val}`);
    else out.push(`OP:${t.val}`);
    i += 1;
  }
  return out;
}

/** Parses TypeScript source into a De Bruijn alpha-canonical token stream with helper inlining. */
export function canonicalizeTypeScriptAst(source: string): CanonicalAstResult {
  const raw = lexTypeScript(source);
  const { helpers, kept } = extractPureHelpers(raw);
  const inlined = new Set<string>();
  const expanded = inlineHelpersPass(kept, helpers, inlined);
  const typed = stripTypeAnnotations(expanded);
  const normalized = unwrapRedundantParens(typed);
  const tokens = alphaNormalize(normalized);
  return { tokens, signature: tokens.join(" "), inlinedHelpers: [...inlined] };
}

/** Computes Jaccard similarity over De Bruijn canonical AST tokens (1.0 for alpha-equivalent code). */
export function computeAstSemanticSimilarity(sourceA: string, sourceB: string): number {
  const a = canonicalizeTypeScriptAst(sourceA);
  const b = canonicalizeTypeScriptAst(sourceB);
  if (a.signature === b.signature) return 1;
  const setA = new Set(a.tokens);
  const setB = new Set(b.tokens);
  if (setA.size === 0 && setB.size === 0) return 1;
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter += 1;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 1 : Math.round((inter / union) * 10_000) / 10_000;
}

/** Compares two TypeScript sources for alpha-equivalence and benign refactor vs semantic change. */
export function compareDecisionSurfaceAst(
  beforeSource: string,
  afterSource: string,
): DecisionSurfaceAstDiff {
  const before = canonicalizeTypeScriptAst(beforeSource);
  const after = canonicalizeTypeScriptAst(afterSource);
  const alphaEquivalent = before.signature === after.signature;
  const jaccardSimilarity = computeAstSemanticSimilarity(beforeSource, afterSource);
  return {
    schema: "debruijn-ast-diff-1",
    alphaEquivalent,
    isBenignRefactor: alphaEquivalent,
    jaccardSimilarity,
    inlinedBefore: before.inlinedHelpers,
    inlinedAfter: after.inlinedHelpers,
    reason: alphaEquivalent
      ? "De Bruijn ASTs are strictly alpha-equivalent (benign rename/comment/helper-extraction refactor)."
      : `Semantic AST divergence detected (Jaccard=${jaccardSimilarity.toFixed(4)}).`,
  };
}
