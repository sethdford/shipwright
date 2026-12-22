import { describe, expect, test } from "bun:test";
import {
  CHAOS_SCENARIOS,
  evaluateChaosTrace,
  synthesizeChaosRegression,
} from "./chaos-synthesizer";

describe("chaos-synthesizer (v18.0 Pillar 5 — Adversarial Chaos-to-Invariant Synthesizer)", () => {
  test("shrinks noisy fault traces via ddmin to exact minimal counterexamples", () => {
    for (const scenario of CHAOS_SCENARIOS) {
      const res = synthesizeChaosRegression(scenario);
      expect(res.faultReproduced).toBe(true);
      expect(res.guardBlocksMinimalTrace).toBe(true);
      expect(res.minimalTraceLength).toBeLessThan(res.initialTraceLength);
      expect(res.minimalTraceLength).toBeGreaterThanOrEqual(2);
      expect(evaluateChaosTrace(scenario.id, res.minimalTrace)).toBe(true);
      expect(res.unguardedSmt2).toContain("(set-logic QF_LIA)");
      expect(res.guardedSmt2).toContain("(set-logic QF_LIA)");
      expect(res.unguardedSmt2).toContain(`_${res.minimalTraceLength}`);
    }
  });
});
