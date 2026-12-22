/**
 * Track 39 (`AutoSpec-Diff` from `sethdford/ai-research`): Cross-Version Formal Specification
 * Semantic Implication & Hazard Prover (F1 pure domain).
 *
 * Compiles `base` and `head` specs into QF_LIA SMT-LIB2 and constructs Z3 implication checks:
 *   - Weakening check: `head ∧ ¬base` is SAT iff `head` permits behaviors forbidden by `base`.
 *   - Tightening check: `base ∧ ¬head` is SAT iff `head` forbids behaviors permitted by `base`.
 * Also flags binder-negation weakening, unsigned subtraction underflow, and division-by-zero traps.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import { type CompiledSpec, compileFormalSpec, type RequirementAtom } from "./spec-compiler";

export type SpecDiffVerdict = "EQUIVALENT" | "TIGHTENED" | "WEAKENED";

export interface SpecSemanticHazard {
  readonly kind: "binder_negation_flip" | "unsigned_sub_underflow" | "div_zero_hazard";
  readonly detail: string;
}

export interface CompiledSpecDiff {
  readonly base: CompiledSpec;
  readonly head: CompiledSpec;
  readonly variables: readonly string[];
  readonly baseExprs: readonly string[];
  readonly headExprs: readonly string[];
  readonly weakeningSmt2: string | null;
  readonly tighteningSmt2: string | null;
  readonly removedSecurityReqs: readonly string[];
  readonly hazards: readonly SpecSemanticHazard[];
}

export interface SpecDiffReport {
  readonly schema: 1;
  readonly baseSource: string;
  readonly headSource: string;
  readonly solver: "z3" | "static-fallback";
  readonly verdict: SpecDiffVerdict;
  readonly weakened: boolean;
  readonly tightened: boolean;
  readonly weakeningWitness?: string;
  readonly tighteningWitness?: string;
  readonly removedSecurityReqs: readonly string[];
  readonly hazards: readonly SpecSemanticHazard[];
  readonly baseDigest: string;
  readonly headDigest: string;
}

function atomToSmtExpr(req: RequirementAtom): string | undefined {
  if (req.constraint) {
    const c = req.constraint;
    return c.op === "!="
      ? `(not (= ${c.variable} ${c.value}))`
      : `(${c.op} ${c.variable} ${c.value})`;
  }
  return req.symbolic?.smtExpr;
}

function conjoin(exprs: readonly string[]): string {
  if (exprs.length === 0) return "true";
  if (exprs.length === 1) return exprs[0] ?? "true";
  return `(and ${exprs.join(" ")})`;
}

function buildImplicationCheckSmt2(
  vars: readonly string[],
  premiseExprs: readonly string[],
  conclusionExprs: readonly string[],
): string | null {
  if (conclusionExprs.length === 0) return null;
  const lines = [
    "; AutoSpec-Diff semantic implication check (premise ∧ ¬conclusion)",
    "(set-logic QF_LIA)",
  ];
  for (const v of vars) lines.push(`(declare-const ${v} Int)`);
  for (const p of premiseExprs) lines.push(`(assert ${p})`);
  lines.push(`(assert (not ${conjoin(conclusionExprs)}))`);
  lines.push("(check-sat)");
  lines.push("(get-model)");
  return `${lines.join("\n")}\n`;
}

function detectSpecHazards(baseMd: string, headMd: string): readonly SpecSemanticHazard[] {
  const hazards: SpecSemanticHazard[] = [];
  const baseUniversal = /\b(?:all|every|always|never)\b|∀/i.test(baseMd);
  const headWeakenedNeg = /\b(?:not all|not every|some .* not|at least one)\b|¬\s*∀/i.test(headMd);
  if (baseUniversal && headWeakenedNeg) {
    hazards.push({
      kind: "binder_negation_flip",
      detail:
        "Universal requirement weakened toward existential negation (¬∀x.P(x) strictly weaker than ∀x.¬P(x))",
    });
  }
  if (/(?<!\w)[a-z_]\w*\s*-\s*[a-z]\w*\s*<=/i.test(headMd) && !/>=/.test(headMd)) {
    hazards.push({
      kind: "unsigned_sub_underflow",
      detail:
        "Subtraction inequality without explicit non-negativity guard (a - b <= c underflow hazard)",
    });
  }
  if (/[a-z0-9_]\s*\/\s*[a-z][a-z0-9_]*/i.test(headMd) && !/!=\s*0|>\s*0|non-?zero/i.test(headMd)) {
    hazards.push({
      kind: "div_zero_hazard",
      detail: "Symbolic division without explicit non-zero denominator guard (a / 0 hazard)",
    });
  }
  return hazards;
}

function findRemovedSecurityReqs(base: CompiledSpec, head: CompiledSpec): readonly string[] {
  const headNorm = new Set(head.requirements.map((r) => r.text.trim().toLowerCase()));
  return base.requirements
    .filter(
      (r) => r.category === "security_invariant" && !headNorm.has(r.text.trim().toLowerCase()),
    )
    .map((r) => `${r.id}: ${r.text}`);
}

/** Compiles base & head specs and synthesizes Z3 semantic implication & hazard checks. */
export function compileSpecDiff(
  baseMd: string,
  headMd: string,
  baseSource = "base.md",
  headSource = "head.md",
): CompiledSpecDiff {
  const base = compileFormalSpec(baseMd, baseSource);
  const head = compileFormalSpec(headMd, headSource);
  const variables = [...new Set([...base.variables, ...head.variables])].sort(byCodeUnit);
  const baseExprs = base.requirements.map(atomToSmtExpr).filter((e): e is string => Boolean(e));
  const headExprs = head.requirements.map(atomToSmtExpr).filter((e): e is string => Boolean(e));
  return {
    base,
    head,
    variables,
    baseExprs,
    headExprs,
    weakeningSmt2: buildImplicationCheckSmt2(variables, headExprs, baseExprs),
    tighteningSmt2: buildImplicationCheckSmt2(variables, baseExprs, headExprs),
    removedSecurityReqs: findRemovedSecurityReqs(base, head),
    hazards: detectSpecHazards(baseMd, headMd),
  };
}

/** Parses Z3 `sat`/`unsat` stdout and extracts compact assignment witness if SAT. */
export function parseZ3ImplicationOutput(stdout: string): {
  readonly ran: boolean;
  readonly sat: boolean;
  readonly witness?: string;
} {
  const status = stdout
    .split(/\r?\n/)
    .find((l) => l.trim() === "sat" || l.trim() === "unsat")
    ?.trim();
  if (!status) return { ran: false, sat: false };
  if (status === "unsat") return { ran: true, sat: false };
  const assigns: string[] = [];
  const re = /\(define-fun\s+(\w+)\s+\(\)\s+Int\s([^)]+)\)/g;
  for (const m of stdout.matchAll(re)) {
    if (m[1] && m[2]) assigns.push(`${m[1]}=${m[2].replace(/\s+/g, " ").trim()}`);
  }
  return {
    ran: true,
    sat: true,
    witness: assigns.length > 0 ? assigns.join(", ") : "sat (counterexample exists)",
  };
}

/** Classifies semantic spec diff verdict fail-closed (`WEAKENED` blocks zero-human merge). */
export function classifySpecDiffVerdict(
  weakenedBySolver: boolean,
  tightenedBySolver: boolean,
  removedSecurityReqs: readonly string[],
  hazards: readonly SpecSemanticHazard[],
): SpecDiffVerdict {
  const hasBinderFlip = hazards.some((h) => h.kind === "binder_negation_flip");
  if (weakenedBySolver || removedSecurityReqs.length > 0 || hasBinderFlip) return "WEAKENED";
  if (tightenedBySolver) return "TIGHTENED";
  return "EQUIVALENT";
}
