import { describe, expect, test } from "bun:test";
import { createAutopilotReceipt, verifyAutopilotReceipt } from "./autopilot";

describe("autopilot (v18.0 Pillar 6 — Closed-Loop Proof-Carrying Autopilot Receipt)", () => {
  test("verifies WOTS-signed closed-loop autopilot receipt and rejects stage tampering", () => {
    const receipt = createAutopilotReceipt({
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
      seed: "test-auto-seed",
    });
    expect(verifyAutopilotReceipt(receipt).verified).toBe(true);
    const tampered = verifyAutopilotReceipt({
      ...receipt,
      stages: { ...receipt.stages, zkCircuitConservationProved: false },
    });
    expect(tampered.verified).toBe(false);
    expect(tampered.violations.length).toBeGreaterThan(0);
  });
});
