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

/** `: number` after a name in a declaration, or after the `)` of a function. */
function isTypeAnnotation(prev: TsTok | undefined, toks: readonly TsTok[], i: number): boolean {
  const [colon, type, after] = toks.slice(i, i + 3);
  if (colon?.val !== ":" || type?.kind !== "id" || !TYPE_KEYWORDS.has(type.val)) return false;
  return prev?.val === ")" || (prev?.kind === "id" && [",", ")", "="].includes(after?.val ?? ""));
}

/** How many tokens from `i` on say something about types only. */
function typeTokensAt(prev: TsTok | undefined, toks: readonly TsTok[], i: number): number {
  const t = toks[i];
  if (t?.val === "export" || t?.val === ";") return 1;
  if (t?.val === "as" && toks[i + 1]?.kind === "id") return 2;
  if (!isTypeAnnotation(prev, toks, i)) return 0;
  let end = i + 2;
  while (toks[end]?.val === "[" && toks[end + 1]?.val === "]") end += 2;
  return end - i;
}

function stripTypeAnnotations(toks: readonly TsTok[]): readonly TsTok[] {
  const out: TsTok[] = [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    const skip = typeTokensAt(out.at(-1), toks, i);
    if (skip === 0) out.push(t);
    i += skip || 1;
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

const DECLARES = new Set(["const", "let", "var"]);
const TAGS: Readonly<Record<string, string>> = { num: "NUM", str: "STR" };

/** Gives each name the number of its first appearance. */
class Scope {
  private readonly names = new Map<string, string>();

  bind(name: string): string {
    const known = this.names.get(name) ?? `$${this.names.size}`;
    this.names.set(name, known);
    return known;
  }

  read(t: TsTok): string {
    if (t.kind !== "id") return `${TAGS[t.kind] ?? "OP"}:${t.val}`;
    return AST_KEYWORDS.has(t.val) ? `KW:${t.val}` : (this.names.get(t.val) ?? `ID:${t.val}`);
  }
}

function alphaNormalize(toks: readonly TsTok[]): readonly string[] {
  const scope = new Scope();
  const out: string[] = [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    const next = toks[i + 1];
    if (t.val === "function" && next?.kind === "id") {
      const brace = toks.findIndex((x, at) => at >= i + 2 && x.val === "{");
      const end = brace === -1 ? toks.length : brace;
      const params = toks.slice(i + 2, end);
      const names = params.filter((p) => p.kind === "id" && !AST_KEYWORDS.has(p.val));
      out.push("FN", ...names.map((p) => scope.bind(p.val)));
      i = Math.max(end, i + 2);
    } else if (DECLARES.has(t.val) && next?.kind === "id") {
      out.push("VAR", scope.bind(next.val));
      i += 2;
    } else {
      out.push(scope.read(t));
      i += 1;
    }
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
