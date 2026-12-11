import { describe, expect, test } from "bun:test";
import { runOfflineCiHoldoutCheck } from "./run-ci-holdout";

describe("tools/eval/run-ci-holdout", () => {
  test("verifies fail-closed ledger, SHA pinning, paired ratchet, SQLite cost capture, and hard vetoes", async () => {
    const summary = await runOfflineCiHoldoutCheck();
    expect(summary.ok).toBe(true);
    expect(summary.casesEvaluated).toBe(8);
    expect(summary.ledgerRows).toBe(96);
    expect(summary.ratchetAccepted).toBe(true);
    expect(summary.incumbentPassK).toBeCloseTo(0.25);
    expect(summary.candidatePassK).toBeCloseTo(1.0);
    expect(summary.capturedSpendUsd).toBeGreaterThan(0);
    expect(summary.checks.every((c) => c.passed)).toBe(true);
  });
});
