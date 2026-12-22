/**
 * Pure local helper extraction & beta-reduction passes for De Bruijn AST canonicalization (F1).
 */
import type { TsTok } from "./debruijn-ast-lexer";

export interface HelperDef {
  readonly name: string;
  readonly params: readonly string[];
  readonly body: readonly TsTok[];
}

export const AST_KEYWORDS = new Set(
  "export default async function const let var if else return throw new try catch finally while for true false null undefined as readonly type interface".split(
    " ",
  ),
);

export function findMatchingTok(
  toks: readonly TsTok[],
  openIdx: number,
  openCh: string,
  closeCh: string,
): number {
  let depth = 0;
  for (let i = openIdx; i < toks.length; i++) {
    const v = toks[i]?.val;
    if (v === openCh) depth += 1;
    else if (v === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return toks.length - 1;
}

function parseParamNames(paramToks: readonly TsTok[]): readonly string[] {
  const params: string[] = [];
  let expectName = true;
  let depth = 0;
  for (const t of paramToks) {
    if (t.val === "(" || t.val === "{" || t.val === "[") depth += 1;
    else if (t.val === ")" || t.val === "}" || t.val === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && t.val === ",") expectName = true;
    else if (depth === 0 && expectName && t.kind === "id" && !AST_KEYWORDS.has(t.val)) {
      params.push(t.val);
      expectName = false;
    }
  }
  return params;
}

function isExportedFnPrefix(toks: readonly TsTok[], idx: number): number {
  if (toks[idx]?.val !== "export") return 0;
  let j = idx + 1;
  if (toks[j]?.val === "default") j += 1;
  if (toks[j]?.val === "async") j += 1;
  return toks[j]?.val === "function" ? j - idx + 1 : 0;
}

function isSingleReturnBody(inner: readonly TsTok[]): boolean {
  if (inner[0]?.val !== "return") return false;
  if (inner.filter((t) => t.val === ";").length > 1) return false;
  const firstLine = inner[0].line;
  return !inner.slice(1).some((t) => t.line > firstLine && AST_KEYWORDS.has(t.val));
}

export function extractPureHelpers(toks: readonly TsTok[]): {
  readonly helpers: Map<string, HelperDef>;
  readonly kept: readonly TsTok[];
} {
  const helpers = new Map<string, HelperDef>();
  const kept: TsTok[] = [];
  let i = 0;
  while (i < toks.length) {
    const cur = toks[i];
    if (!cur) break;
    const expSpan = isExportedFnPrefix(toks, i);
    if (expSpan > 0) {
      kept.push(...toks.slice(i, i + expSpan));
      i += expSpan;
      continue;
    }
    const next = toks[i + 1];
    if (cur.val === "function" && next?.kind === "id" && toks[i + 2]?.val === "(") {
      const closeParen = findMatchingTok(toks, i + 2, "(", ")");
      let braceStart = closeParen + 1;
      while (braceStart < toks.length && toks[braceStart]?.val !== "{") braceStart += 1;
      const closeBrace = findMatchingTok(toks, braceStart, "{", "}");
      const inner = toks.slice(braceStart + 1, closeBrace);
      if (isSingleReturnBody(inner)) {
        helpers.set(next.val, {
          name: next.val,
          params: parseParamNames(toks.slice(i + 3, closeParen)),
          body: inner.slice(1).filter((t) => t.val !== ";"),
        });
        i = closeBrace + 1;
        continue;
      }
    }
    kept.push(cur);
    i += 1;
  }
  return { helpers, kept };
}

function splitCallArgs(toks: readonly TsTok[]): readonly (readonly TsTok[])[] {
  const args: TsTok[][] = [];
  let cur: TsTok[] = [];
  let depth = 0;
  for (const t of toks) {
    if (t.val === "(" || t.val === "[" || t.val === "{") depth += 1;
    else if (t.val === ")" || t.val === "]" || t.val === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && t.val === ",") {
      args.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length > 0) args.push(cur);
  return args;
}

function expandHelperCall(
  helper: HelperDef,
  args: readonly (readonly TsTok[])[],
  out: TsTok[],
): void {
  const subst = new Map<string, readonly TsTok[]>();
  for (let k = 0; k < helper.params.length; k++) {
    const pName = helper.params[k];
    const argVal = args[k];
    if (pName && argVal) subst.set(pName, argVal);
  }
  for (const bt of helper.body) {
    const rep = bt.kind === "id" ? subst.get(bt.val) : undefined;
    if (rep) out.push(...rep);
    else out.push(bt);
  }
}

export function inlineHelpersPass(
  toks: readonly TsTok[],
  helpers: ReadonlyMap<string, HelperDef>,
  inlined: Set<string>,
  depth = 0,
): readonly TsTok[] {
  if (depth >= 4 || helpers.size === 0) return toks;
  const out: TsTok[] = [];
  let changed = false;
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (!t) break;
    const isMethod = toks[i - 1]?.val === ".";
    const helper =
      !isMethod && t.kind === "id" && toks[i + 1]?.val === "(" ? helpers.get(t.val) : undefined;
    if (helper) {
      const close = findMatchingTok(toks, i + 1, "(", ")");
      const args = splitCallArgs(toks.slice(i + 2, close));
      if (args.length === helper.params.length) {
        expandHelperCall(helper, args, out);
        inlined.add(helper.name);
        changed = true;
        i = close + 1;
        continue;
      }
    }
    out.push(t);
    i += 1;
  }
  return changed ? inlineHelpersPass(out, helpers, inlined, depth + 1) : out;
}
