import { describe, expect, test } from "bun:test";
import {
  DEFAULT_VERIFICATION_PROBES,
  planKillFirstLadder,
  shouldKillEarly,
} from "./kill-first-boed";

describe("Kill-First BOED Verification Ladder (MixedCodesBOED.lean Theorem 9)", () => {
  test("shouldKillEarly enforces exact Theorem 9 inequality c1 < p_kill * c2", () => {
    // Cheap $0.001 probe with 25% kill rate ahead of $0.25 LLM review: 0.001 < 0.0625
    expect(shouldKillEarly(0.001, 0.25, 0.25)).toBe(true);
    // Boundary equality 0.05 === 0.25 * 0.20 is NOT strictly dominant
    expect(shouldKillEarly(0.05, 0.2, 0.25)).toBe(false);
    // Expensive probe with low kill rate fails dominance
    expect(shouldKillEarly(0.1, 0.2, 0.2)).toBe(false);
  });

  test("planKillFirstLadder orders cheap high-kill deterministic checks before expensive LLM review", () => {
    const plan = planKillFirstLadder(DEFAULT_VERIFICATION_PROBES);
    expect(plan.steps[0]?.id).toBe("decision-diff");
    expect(plan.steps[1]?.id).toBe("refineact");
    expect(plan.steps.at(-1)?.id).toBe("llm-review");
    // Expected BOED cost strictly beats flat cost by >3x
    expect(plan.expectedBoedCostUsd).toBeLessThan(plan.flatCostUsd);
    expect(plan.savingsMultiplier).toBeGreaterThan(3);
    expect(plan.expectedSavingsPct).toBeGreaterThan(65);
    // All cheap deterministic front-stages satisfy Theorem 9 cost-dominance
    for (const step of plan.steps.slice(0, 5)) {
      expect(step.costDominant).toBe(true);
    }
  });

  test("handles reversed input probes and computes exact two-stage expectation", () => {
    const plan = planKillFirstLadder([
      { id: "expensive", label: "LLM", costUsd: 1.0, pKill: 0.5, deterministic: false },
      { id: "cheap", label: "Z3", costUsd: 0.01, pKill: 0.5, deterministic: true },
    ]);
    expect(plan.steps.map((s) => s.id)).toEqual(["cheap", "expensive"]);
    expect(plan.flatCostUsd).toBe(1.01);
    // E[cost] = 0.01 + 0.5 * 1.0 = 0.51
    expect(plan.expectedBoedCostUsd).toBeCloseTo(0.51, 5);
    expect(plan.cumulativeKillProb).toBeCloseTo(0.75, 5);
  });
});
