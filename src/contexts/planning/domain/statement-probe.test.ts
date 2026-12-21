import { describe, expect, test } from "bun:test";
import {
  classifyStatementProbe,
  compileStatementProbeSmt2,
  parseSmtOutcome,
} from "./statement-probe";

describe("statement-probe (v13.0 Pillar 2a)", () => {
  test("compiles 3 QF_LIA SMT2 queries separating preconditions from goals", () => {
    const q = compileStatementProbeSmt2(
      "Precondition: retries >= 0\nPrecondition: retries <= 5\nPostcondition: retries <= 3",
    );
    expect(q.preconditionCount).toBe(2);
    expect(q.goalCount).toBe(1);
    expect(q.antecedentSatSmt2).toContain("(set-logic QF_LIA)");
    expect(q.negationSatSmt2).toContain("(not (<= v_retries 3))");
  });

  test("classifies NON_TRIVIAL, VACUOUS, REFUTED, TRIVIAL, EMPTY_CONTRACT, and B6 NOT_RUN", () => {
    expect(
      classifyStatementProbe({
        preconditionCount: 2,
        goalCount: 1,
        antecedent: "sat",
        goalWithAntecedent: "sat",
        negatedGoalWithAntecedent: "sat",
      }),
    ).toMatchObject({ verdict: "NON_TRIVIAL", sound: true });

    expect(
      classifyStatementProbe({
        preconditionCount: 2,
        goalCount: 1,
        antecedent: "unsat",
        goalWithAntecedent: "unsat",
        negatedGoalWithAntecedent: "unsat",
      }),
    ).toMatchObject({ verdict: "VACUOUS", sound: false });

    expect(
      classifyStatementProbe({
        preconditionCount: 1,
        goalCount: 1,
        antecedent: "sat",
        goalWithAntecedent: "unsat",
        negatedGoalWithAntecedent: "sat",
      }),
    ).toMatchObject({ verdict: "REFUTED", sound: false });

    expect(
      classifyStatementProbe({
        preconditionCount: 1,
        goalCount: 1,
        antecedent: "sat",
        goalWithAntecedent: "sat",
        negatedGoalWithAntecedent: "unsat",
      }),
    ).toMatchObject({ verdict: "TRIVIAL", sound: false });

    expect(
      classifyStatementProbe({
        preconditionCount: 1,
        goalCount: 0,
        antecedent: "sat",
        goalWithAntecedent: "sat",
        negatedGoalWithAntecedent: "sat",
      }),
    ).toMatchObject({ verdict: "EMPTY_CONTRACT", sound: false });

    expect(
      classifyStatementProbe({
        preconditionCount: 1,
        goalCount: 1,
        antecedent: "not_run",
        goalWithAntecedent: "sat",
        negatedGoalWithAntecedent: "sat",
      }),
    ).toMatchObject({ verdict: "NOT_RUN", sound: false });
  });

  test("parseSmtOutcome fails closed on exit 127, timeout, or garbage stdout", () => {
    expect(parseSmtOutcome("sat\n", 0, false)).toBe("sat");
    expect(parseSmtOutcome("unsat\n", 0, false)).toBe("unsat");
    expect(parseSmtOutcome("", 127, false)).toBe("not_run");
    expect(parseSmtOutcome("sat\n", 0, true)).toBe("not_run");
    expect(parseSmtOutcome("error: bad syntax\n", 1, false)).toBe("not_run");
  });
});
