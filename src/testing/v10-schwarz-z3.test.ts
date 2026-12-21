import { describe, expect, test } from "bun:test";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import {
  buildSchwarzRepairPacket,
  parseZ3CounterexampleModel,
  renderSchwarzRepairDirective,
} from "../contexts/quality";

describe("Live Z3 Schwarz Obligation-Local Proof Repair & Independent Witness Check", () => {
  test("real Z3 generates concrete counterexample model that independent witness checker verifies", async () => {
    const runner = new BunProcessRunner();
    const smt = [
      "(set-logic QF_LIA)",
      "(declare-const balance Int)",
      "(declare-const withdraw Int)",
      "(assert (>= balance 0))",
      "(assert (> withdraw 0))",
      "(assert (not (>= (- balance withdraw) 0)))",
      "(check-sat)",
      "(get-model)",
    ].join("\n");
    const res = await runner.run({ argv: ["z3", "-in"], stdin: smt, timeoutMs: 10_000 });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trimStart().startsWith("sat")).toBe(true);

    const bindings = parseZ3CounterexampleModel(res.stdout);
    expect(bindings.length).toBeGreaterThanOrEqual(2);

    const packet = buildSchwarzRepairPacket({
      obligationId: "LIVE-Z3-BALANCE",
      status: "counterexample",
      currentTheory: "QF_LIA",
      checkedFacts: ["balance >= 0", "withdraw > 0"],
      failingObligation: "balance - withdraw >= 0",
      rawModel: res.stdout,
      predicate: { lhs: "balance - withdraw", op: ">=", rhs: "0" },
    });
    expect(packet.witnessCheck?.verifiedCounterexample).toBe(true);
    expect(packet.witnessCheck?.predicateHeld).toBe(false);
    expect(renderSchwarzRepairDirective(packet)).toContain("Independent witness check: CONFIRMED");
  });
});
