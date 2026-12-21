/**
 * Shipwright v13.0 Pillar 2a (ADR-0038): Live Z3 Statement Non-Triviality `#probe`.
 *
 * Red-team hardened (C4):
 *  - Namespaces every SMT-LIB2 identifier (`v_<name>`) so SMT-LIB2 reserved symbols (`_`, `as`,
 *    `let`, `forall`, `exists`, `assert`) cannot cause Z3 parse errors.
 *  - Rejects non-safe integer bounds (`!Number.isSafeInteger`) rather than emitting `1e+21`.
 *  - `parseSmtOutcome()` fails closed (`not_run`) on ANY non-zero exit code, timeout, or `(error` line.
 */
import { compileSpecToVir, type VirConstraint, type VirDocument } from "./verification-ir";

export type StatementProbeVerdict =
  "NON_TRIVIAL" | "VACUOUS" | "TRIVIAL" | "REFUTED" | "EMPTY_CONTRACT" | "NOT_RUN";

export type SmtSatOutcome = "sat" | "unsat" | "unknown" | "not_run";

export interface StatementProbeQueries {
  readonly vir: VirDocument;
  readonly preconditionCount: number;
  readonly goalCount: number;
  readonly invalidBounds: boolean;
  readonly antecedentSatSmt2: string;
  readonly goalSatSmt2: string;
  readonly negationSatSmt2: string;
}

export interface StatementProbeReport {
  readonly schema: "statement-probe-1";
  readonly verdict: StatementProbeVerdict;
  readonly sound: boolean;
  readonly preconditionCount: number;
  readonly goalCount: number;
  readonly outcomes: {
    readonly antecedent: SmtSatOutcome;
    readonly goalWithAntecedent: SmtSatOutcome;
    readonly negatedGoalWithAntecedent: SmtSatOutcome;
  };
  readonly reason: string;
}

function smtVar(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9_]/g, "_");
  return `v_${clean || "x"}`;
}

function smtInt(n: number): string | null {
  if (!Number.isSafeInteger(n)) return null;
  return n < 0 ? `(- ${Math.abs(n)})` : String(n);
}

function toSmtAtom(c: VirConstraint): string | null {
  const rhs = smtInt(c.bound);
  if (rhs === null) return null;
  const lhs = smtVar(c.variable);
  if (c.op === "!=") return `(not (= ${lhs} ${rhs}))`;
  return `(${c.op} ${lhs} ${rhs})`;
}

function joinAnd(exprs: readonly string[]): string {
  if (exprs.length === 0) return "true";
  if (exprs.length === 1) return exprs[0] ?? "true";
  return `(and ${exprs.join(" ")})`;
}

function buildQuery(decls: readonly string[], assertions: readonly string[]): string {
  return [
    "(set-logic QF_LIA)",
    ...decls,
    ...assertions.map((a) => `(assert ${a})`),
    "(check-sat)",
  ].join("\n");
}

/** Compiles the 3 Z3 QF_LIA `#probe` scripts with safe namespaced symbols and integer bounds. */
export function compileStatementProbeSmt2(
  specText: string,
  name = "SpecContract",
): StatementProbeQueries {
  const vir = compileSpecToVir(specText, name);
  const decls = vir.variables.map((v) => `(declare-const ${smtVar(v.name)} Int)`);
  const precs = vir.constraints.filter((c) => c.kind === "precondition");
  const goals = vir.constraints.filter((c) => c.kind !== "precondition");
  const precAtoms = precs.map(toSmtAtom);
  const goalAtoms = goals.map(toSmtAtom);
  const invalidBounds = precAtoms.some((a) => a === null) || goalAtoms.some((a) => a === null);
  const pExpr = joinAnd(precAtoms.filter((a): a is string => a !== null));
  const gExpr = joinAnd(goalAtoms.filter((a): a is string => a !== null));
  return {
    vir,
    preconditionCount: precs.length,
    goalCount: goals.length,
    invalidBounds,
    antecedentSatSmt2: buildQuery(decls, [pExpr]),
    goalSatSmt2: buildQuery(decls, [pExpr, gExpr]),
    negationSatSmt2: buildQuery(decls, [pExpr, `(not ${gExpr})`]),
  };
}

/** Parses Z3 stdout strictly — fails closed (`not_run`) on non-zero exit, timeout, or `(error`. */
export function parseSmtOutcome(
  stdout: string,
  exitCode: number,
  timedOut: boolean,
): SmtSatOutcome {
  if (timedOut || exitCode !== 0) return "not_run";
  if (/^\s*\(error\b/im.test(stdout)) return "not_run";
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "sat" || line === "unsat" || line === "unknown") return line;
  }
  return "not_run";
}

function resolveProbeVerdict(
  goalCount: number,
  o: StatementProbeReport["outcomes"],
): { readonly verdict: StatementProbeVerdict; readonly reason: string } {
  if (goalCount === 0) {
    return { verdict: "EMPTY_CONTRACT", reason: "Specification declares zero falsifiable goals." };
  }
  if (
    [o.antecedent, o.goalWithAntecedent, o.negatedGoalWithAntecedent].some(
      (x) => x === "not_run" || x === "unknown",
    )
  ) {
    return {
      verdict: "NOT_RUN",
      reason: "B6 fail-closed: Z3 unavailable, errored, timed out, or unknown.",
    };
  }
  if (o.antecedent === "unsat") {
    return { verdict: "VACUOUS", reason: "Preconditions are unsatisfiable (vacuous contract)." };
  }
  if (o.goalWithAntecedent === "unsat") {
    return { verdict: "REFUTED", reason: "Goal contradicts preconditions (unsatisfiable spec)." };
  }
  if (o.negatedGoalWithAntecedent === "unsat") {
    return { verdict: "TRIVIAL", reason: "Goal is a tautology already implied by preconditions." };
  }
  return {
    verdict: "NON_TRIVIAL",
    reason: "Specification is non-vacuous, satisfiable, and falsifiable.",
  };
}

/** Classifies a frozen specification from the 3 `#probe` Z3 outcomes (fails closed on NOT_RUN). */
export function classifyStatementProbe(input: {
  readonly preconditionCount: number;
  readonly goalCount: number;
  readonly antecedent: SmtSatOutcome;
  readonly goalWithAntecedent: SmtSatOutcome;
  readonly negatedGoalWithAntecedent: SmtSatOutcome;
}): StatementProbeReport {
  const outcomes = {
    antecedent: input.antecedent,
    goalWithAntecedent: input.goalWithAntecedent,
    negatedGoalWithAntecedent: input.negatedGoalWithAntecedent,
  };
  const { verdict, reason } = resolveProbeVerdict(input.goalCount, outcomes);
  return {
    schema: "statement-probe-1",
    verdict,
    sound: verdict === "NON_TRIVIAL",
    preconditionCount: input.preconditionCount,
    goalCount: input.goalCount,
    outcomes,
    reason,
  };
}
