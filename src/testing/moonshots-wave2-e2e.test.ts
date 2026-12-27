import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { modelCheckConcurrency } from "../contexts/quality";
import { solverAnswer } from "../shared/kernel/solver";

function runZ3Stdout(smt2: string): string {
  const res = spawnSync("z3", ["-in"], { input: smt2, encoding: "utf8", timeout: 15_000 });
  return res.stdout ?? "";
}

describe("Wave 2 Moonshots 6-10: Live Z3 & Autonomous Formal Engineering E2E", () => {
  test("M10 Concurrency Model Checker: proves ordered locking safe + Z3 mutex UNSAT, catches AB-BA deadlock", () => {
    const safeRes = modelCheckConcurrency([
      {
        workerId: "w1",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "critical", section: "db" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
      {
        workerId: "w2",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "critical", section: "db" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
    ]);
    expect(safeRes.deadlockFree).toBe(true);
    expect(safeRes.mutualExclusionHolds).toBe(true);
    expect(solverAnswer(runZ3Stdout(safeRes.mutualExclusionSmt2))).toBe("unsat");

    const deadlockRes = modelCheckConcurrency([
      {
        workerId: "w1",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
      {
        workerId: "w2",
        steps: [
          { op: "acquire", lock: "L2" },
          { op: "acquire", lock: "L1" },
          { op: "release", lock: "L1" },
          { op: "release", lock: "L2" },
        ],
      },
    ]);
    expect(deadlockRes.deadlockFree).toBe(false);
    expect(deadlockRes.counterexampleTrace).toContain("w1:acquire(L1)");
    expect(deadlockRes.counterexampleTrace).toContain("w2:acquire(L2)");
  });
});
