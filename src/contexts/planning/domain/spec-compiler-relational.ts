import { trimChars } from "../../../shared/kernel/text";

/**
 * Pillar 1 (v7.0+): Multi-variable linear relational & finite state-machine (FSM)
 * SMT-LIB2 constraint extractor for `compileFormalSpec` (F1 pure domain).
 */

export interface SymbolicConstraint {
  readonly smtExpr: string;
  readonly variables: readonly string[];
  readonly kind: "relational" | "state_transition";
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "be",
  "is",
  "are",
  "in",
  "of",
  "on",
  "or",
  "and",
  "all",
  "any",
  "not",
  "no",
  "for",
  "with",
  "from",
  "into",
  "this",
  "that",
  "must",
  "should",
  "shall",
  "may",
  "will",
  "can",
  "cannot",
  "never",
  "always",
  "zero",
  "one",
]);

function normIdent(raw: string): string {
  const clean = trimChars(raw.toLowerCase().replace(/[^a-z0-9_]+/g, "_"), "_");
  return /^[a-z]/.test(clean) ? clean : `v_${clean || "x"}`;
}

function isValidVar(raw: string): boolean {
  const lower = raw.toLowerCase();
  return /^[a-z][a-z0-9_]{1,30}$/.test(lower) && !STOP_WORDS.has(lower);
}

type SmtOp = ">=" | "<=" | ">" | "<" | "=" | "!=";

function normOp(raw: string): SmtOp {
  if (raw === "==" || raw === "===") return "=";
  if (raw === "!==" || raw === "!=") return "!=";
  if (raw === ">=" || raw === "<=" || raw === ">" || raw === "<" || raw === "=") return raw;
  return "=";
}

function formatSmtComparison(op: SmtOp, lhs: string, rhs: string): string {
  return op === "!=" ? `(not (= ${lhs} ${rhs}))` : `(${op} ${lhs} ${rhs})`;
}

const NAME = "[a-z][a-z0-9_]{1,30}";
const COMPARISON = String.raw`\b(${NAME})\s*(?:(?:must|should|shall)\s+(?:be\s+)?)?(<=|>=|!==?|===?|<|>)\s*(${NAME})`;
/** `a <= b - c` and `a must be <= b + 1`. */
const THREE_VAR_RE = new RegExp(String.raw`${COMPARISON}\s*([+-])\s*(${NAME}|-?\d+)\b`, "i");
const TWO_VAR_MATH_RE = new RegExp(String.raw`${COMPARISON}\b`, "i");

const TWO_VAR_PHRASES: ReadonlyArray<{
  readonly re: RegExp;
  readonly op: SmtOp;
}> = [
  {
    re: /\b([a-z][a-z0-9_]{1,30})\s+(?:must not|cannot|shall not|never)\s+exceed\s+([a-z][a-z0-9_]{1,30})\b/i,
    op: "<=",
  },
  {
    re: /\b([a-z][a-z0-9_]{1,30})\s+(?:must|should|shall)\s+be\s+(?:at most|no more than)\s+([a-z][a-z0-9_]{1,30})\b/i,
    op: "<=",
  },
  {
    re: /\b([a-z][a-z0-9_]{1,30})\s+(?:must|should|shall)\s+be\s+(?:at least|no less than)\s+([a-z][a-z0-9_]{1,30})\b/i,
    op: ">=",
  },
  {
    re: /\b([a-z][a-z0-9_]{1,30})\s+(?:must|should|shall)\s+be\s+(?:less than|below|under)\s+([a-z][a-z0-9_]{1,30})\b/i,
    op: "<",
  },
  {
    re: /\b([a-z][a-z0-9_]{1,30})\s+(?:must|should|shall)\s+(?:exceed|be\s+(?:greater than|more than|above))\s+([a-z][a-z0-9_]{1,30})\b/i,
    op: ">",
  },
];

function extractThreeVarRelational(line: string): SymbolicConstraint | undefined {
  const m3 = THREE_VAR_RE.exec(line);
  if (!m3?.[1] || !m3[2] || !m3[3] || !m3[4] || !m3[5]) return undefined;
  if (!isValidVar(m3[1]) || !isValidVar(m3[3])) return undefined;
  const isNum = /^-?\d+$/.test(m3[5]);
  if (!isNum && !isValidVar(m3[5])) return undefined;
  const lhs = normIdent(m3[1]);
  const r1 = normIdent(m3[3]);
  const r2 = isNum ? m3[5] : normIdent(m3[5]);
  const vars = isNum ? [lhs, r1] : [lhs, r1, r2];
  return {
    smtExpr: formatSmtComparison(normOp(m3[2]), lhs, `(${m3[4]} ${r1} ${r2})`),
    variables: [...new Set(vars)],
    kind: "relational",
  };
}

/** Extracts 2-variable and 3-variable linear arithmetic relations (`a <= b - c`, `x < y`). */
export function extractRelationalConstraint(line: string): SymbolicConstraint | undefined {
  const three = extractThreeVarRelational(line);
  if (three) return three;
  const m2 = TWO_VAR_MATH_RE.exec(line);
  if (m2?.[1] && m2[2] && m2[3] && isValidVar(m2[1]) && isValidVar(m2[3])) {
    const lhs = normIdent(m2[1]);
    const rhs = normIdent(m2[3]);
    return {
      smtExpr: formatSmtComparison(normOp(m2[2]), lhs, rhs),
      variables: [...new Set([lhs, rhs])],
      kind: "relational",
    };
  }
  for (const { re, op } of TWO_VAR_PHRASES) {
    const mp = re.exec(line);
    if (mp?.[1] && mp[2] && isValidVar(mp[1]) && isValidVar(mp[2])) {
      const lhs = normIdent(mp[1]);
      const rhs = normIdent(mp[2]);
      return {
        smtExpr: formatSmtComparison(op, lhs, rhs),
        variables: [...new Set([lhs, rhs])],
        kind: "relational",
      };
    }
  }
  return undefined;
}

const STATE = "[a-z][a-z0-9_-]{1,24}";
const FROM_TO = String.raw`(${STATE})\s*(?:to|->|→)\s*(${STATE})\b`;
const FORBID = String.raw`(?:cannot|must not|never|may not|forbid(?:den)?)\s+(?:transition|move)\s+(?:from\s+)?`;
const ALLOW = String.raw`(?:must\s+)?(?:allow|permit|enable)\s+(?:transition\s+(?:from\s+)?)?`;

const FSM_FORBIDDEN_RES = [
  new RegExp(String.raw`\b${FORBID}${FROM_TO}`, "i"),
  /\b([a-z][a-z0-9_-]{1,24})\s*(?:->|→)\s*([a-z][a-z0-9_-]{1,24})\s+(?:is\s+)?(?:forbidden|disallowed|prohibited|invalid|blocked)\b/i,
];

const FSM_ALLOWED_RES = [
  new RegExp(String.raw`\b${ALLOW}${FROM_TO}`, "i"),
  /\b([a-z][a-z0-9_-]{1,24})\s*(?:->|→)\s*([a-z][a-z0-9_-]{1,24})\s+(?:is\s+)?(?:allowed|permitted|valid|required)\b/i,
];

function makeTransitionConstraint(from: string, to: string, allowed: 0 | 1): SymbolicConstraint {
  const v = `tr_${normIdent(from)}_to_${normIdent(to)}`;
  return { smtExpr: `(= ${v} ${allowed})`, variables: [v], kind: "state_transition" };
}

/** Extracts finite state-machine transition rules (`cancelled -> shipped forbidden`). */
export function extractStateTransitionConstraint(line: string): SymbolicConstraint | undefined {
  for (const re of FSM_FORBIDDEN_RES) {
    const m = re.exec(line);
    if (m?.[1] && m[2]) return makeTransitionConstraint(m[1], m[2], 0);
  }
  for (const re of FSM_ALLOWED_RES) {
    const m = re.exec(line);
    if (m?.[1] && m[2]) return makeTransitionConstraint(m[1], m[2], 1);
  }
  return undefined;
}

/** Extracts relational or FSM symbolic constraints when no unary numeric bound matched. */
export function extractSymbolicConstraint(line: string): SymbolicConstraint | undefined {
  return extractRelationalConstraint(line) ?? extractStateTransitionConstraint(line);
}

/** Static contradiction fallback for opposing FSM transition assertions (`0` vs `1`). */
export function detectSymbolicContradictions(
  reqs: ReadonlyArray<{ readonly id: string; readonly symbolic?: SymbolicConstraint }>,
): readonly string[] {
  const seen = new Map<string, { readonly zero: string[]; readonly one: string[] }>();
  for (const r of reqs) {
    if (r.symbolic?.kind !== "state_transition" || !r.symbolic.variables[0]) continue;
    const v = r.symbolic.variables[0];
    const entry = seen.get(v) ?? { zero: [], one: [] };
    if (r.symbolic.smtExpr.endsWith(" 0)")) entry.zero.push(r.id);
    if (r.symbolic.smtExpr.endsWith(" 1)")) entry.one.push(r.id);
    seen.set(v, entry);
  }
  const bad: string[] = [];
  for (const { zero, one } of seen.values()) {
    if (zero.length > 0 && one.length > 0) bad.push(...zero, ...one);
  }
  return [...new Set(bad)];
}
