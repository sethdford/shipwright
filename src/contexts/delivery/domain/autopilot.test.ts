import { describe, expect, test } from "bun:test";
import { createAutopilotReceipt, verifyAutopilotReceipt } from "./autopilot";

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

describe("autopilot (v18.0 Pillar 6 — Closed-Loop Proof-Carrying Autopilot Receipt)", () => {
  test("accepts an intact receipt and rejects stage tampering", () => {
    const receipt = createAutopilotReceipt(
      {
        runId: "auto-1",
        service: "checkout-api",
        logOldRoot: "a".repeat(64),
        logNewRoot: "b".repeat(64),
        stages: {
          shadowDbReplayProved: true,
          runtimeDriftCaught: true,
          z3RollbackSafe: true,
          fencedRollbackApplied: true,
          staleFenceRejected: true,
          transparencyConsistencyProved: true,
          zkCircuitConservationProved: true,
        },
      },
      sha,
    );
    expect(verifyAutopilotReceipt(receipt, sha).verified).toBe(true);
    const tampered = verifyAutopilotReceipt(
      {
        ...receipt,
        stages: { ...receipt.stages, zkCircuitConservationProved: false },
      },
      sha,
    );
    expect(tampered.verified).toBe(false);
    expect(tampered.violations.length).toBeGreaterThan(0);
  });
});
