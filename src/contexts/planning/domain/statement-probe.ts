/**
 * Shipwright v13.0 Pillar 2a (ADR-0038): Live Z3 Statement Non-Triviality `#probe`.
 *
 * Ported from `sethdford/ai-research` v39.1.0 `verified-claims-pipeline/probe`:
 * A green proof of a vacuous (`P => G` where `P` is unsat) or trivial (`P => G` where `¬G` is unsat
 * without implementation semantics) contract proves nothing. Before an agent writes a line of code,
 * `#probe` runs three Z3 QF_LIA queries on the frozen specification:
 *  - `VACUOUS`: preconditions `P` are unsatisfiable (`P` is unsat -> any claim holds vacuously).
 *  - `REFUTED`: `P ∧ G` is unsatisfiable while `P` is sat (spec contradicts its own preconditions).
 *  - `TRIVIAL`: `P ∧ ¬G` is unsatisfiable while `P` is sat (postcondition holds automatically).
 *  - `NON_TRIVIAL`: both `P ∧ G` and `P ∧ ¬G` are satisfiable (meaningful, falsifiable contract).
 *  - `NOT_RUN`: solver unavailable or timed out (fails closed per B6).
 */
import { compileSpecToVir, type VirConstraint, type VirDocument } from "./verification-ir";

export type StatementProbeVerdict =
  "NON_TRIVIAL" | "VACUOUS" | "TRIVIAL" | "REFUTED" | "EMPTY_CONTRACT" | "NOT_RUN";

export type SmtSatOutcome = "sat" | "unsat" | "unknown" | "not_run";

export interface StatementProbeQueries {
  readonly vir: VirDocument;
  readonly preconditionCount: number;
  readonly goalCount: number;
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

function smtInt(n: number): string {
  return n < 0 ? `(- ${Math.abs(n)})` : String(n);
}

function toSmtAtom(c: VirConstraint): string {
  const rhs = smtInt(c.bound);
  if (c.op === "!=") return `(not (= ${c.variable} ${rhs}))`;
  return `(${c.op} ${c.variable} ${rhs})`;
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

/**
 * Splits VIR constraints into preconditions (`precondition`) vs goals (`postcondition` / `invariant`)
 * and compiles the three Z3 QF_LIA `#probe` scripts.
 */
export function compileStatementProbeSmt2(
  specText: string,
  name = "SpecContract",
): StatementProbeQueries {
  const vir = compileSpecToVir(specText, name);
  const decls = vir.variables.map((v) => `(declare-const ${v.name} Int)`);
  const precs = vir.constraints.filter((c) => c.kind === "precondition");
  const goals = vir.constraints.filter((c) => c.kind !== "precondition");
  const pExpr = joinAnd(precs.map(toSmtAtom));
  const gExpr = joinAnd(goals.map(toSmtAtom));
  return {
    vir,
    preconditionCount: precs.length,
    goalCount: goals.length,
    antecedentSatSmt2: buildQuery(decls, [pExpr]),
    goalSatSmt2: buildQuery(decls, [pExpr, gExpr]),
    negationSatSmt2: buildQuery(decls, [pExpr, `(not ${gExpr})`]),
  };
}

/** Parses the first `sat`/`unsat`/`unknown` verdict line from Z3 stdout. */
export function parseSmtOutcome(
  stdout: string,
  exitCode: number,
  timedOut: boolean,
): SmtSatOutcome {
  if (timedOut || exitCode === 127) return "not_run";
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
    return { verdict: "NOT_RUN", reason: "B6 fail-closed: Z3 unavailable, timed out, or unknown." };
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
