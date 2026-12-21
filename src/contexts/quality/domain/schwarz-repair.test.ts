import { describe, expect, test } from "bun:test";
import {
  buildSchwarzRepairPacket,
  parseZ3CounterexampleModel,
  renderSchwarzRepairDirective,
  selectNextSmtTheory,
  verifyWitnessIndependently,
} from "./schwarz-repair";

describe("Schwarz Obligation-Local Proof Repair & Independent Witness Checker", () => {
  test("parses multi-line Z3 counterexample models with negative Ints and Bools", () => {
    const rawModel = `sat
(
  (define-fun balance () Int
    10)
  (define-fun withdraw () Int
    25)
  (define-fun delta () Int
    (- 15))
  (define-fun overdraftAllowed () Bool
    false)
)`;
    const bindings = parseZ3CounterexampleModel(rawModel);
    expect(bindings).toEqual([
      { name: "balance", sort: "Int", value: 10 },
      { name: "withdraw", sort: "Int", value: 25 },
      { name: "delta", sort: "Int", value: -15 },
      { name: "overdraftAllowed", sort: "Bool", value: false },
    ]);
  });

  test("independently confirms valid counterexamples and rejects spurious solver claims", () => {
    const bindings = [
      { name: "balance", sort: "Int" as const, value: 10 },
      { name: "withdraw", sort: "Int" as const, value: 25 },
    ];
    const confirmed = verifyWitnessIndependently(
      { lhs: "balance - withdraw", op: ">=", rhs: "0" },
      bindings,
    );
    expect(confirmed.verifiedCounterexample).toBe(true);
    expect(confirmed.predicateHeld).toBe(false);
    expect(confirmed.lhsValue).toBe(-15);

    const spurious = verifyWitnessIndependently({ lhs: "balance - withdraw", op: ">=", rhs: "0" }, [
      { name: "balance", sort: "Int", value: 50 },
      { name: "withdraw", sort: "Int", value: 20 },
    ]);
    expect(spurious.verifiedCounterexample).toBe(false);
    expect(spurious.predicateHeld).toBe(true);
    expect(spurious.reason).toContain("Spurious witness");
  });

  test("escalates SMT theory on unknown/timeout and renders obligation-local Schwarz directive", () => {
    expect(selectNextSmtTheory("QF_LIA", "unknown")).toBe("QF_NIA");
    expect(selectNextSmtTheory("QF_NIA", "timeout")).toBe("QF_BV");
    expect(selectNextSmtTheory("QF_BV", "unknown")).toBe("AUFLIA");
    expect(selectNextSmtTheory("QF_LIA", "counterexample")).toBe("QF_LIA");

    const packet = buildSchwarzRepairPacket({
      obligationId: "INV-NONNEG-BALANCE",
      status: "counterexample",
      currentTheory: "QF_LIA",
      checkedFacts: ["balance >= 0", "withdraw > 0"],
      failingObligation: "balance - withdraw >= 0",
      rawModel: "(define-fun balance () Int 5) (define-fun withdraw () Int 9)",
      predicate: { lhs: "balance - withdraw", op: ">=", rhs: "0" },
    });
    expect(packet.witnessCheck?.verifiedCounterexample).toBe(true);
    const md = renderSchwarzRepairDirective(packet);
    expect(md).toContain("Schwarz Obligation-Local Proof Repair (INV-NONNEG-BALANCE)");
    expect(md).toContain("Independent witness check: CONFIRMED");
    expect(md).toContain("balance=5, withdraw=9");
  });
});
