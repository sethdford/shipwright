import { describe, expect, test } from "bun:test";
import { seededRandom } from "../../../shared/kernel/numbers";
import { generateChaosSchedule, verifyDstInvariants } from "./dst-sim";

describe("DST schedule generator & invariant checker", () => {
  test("produces bit-identical chaos schedules for the same seed", () => {
    const a = generateChaosSchedule(1337, 40);
    const b = generateChaosSchedule(1337, 40);
    const c = generateChaosSchedule(1338, 40);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(seededRandom(42)()).toBe(seededRandom(42)());
  });

  test("flags double ownership, stale fence bypass, and journal non-monotonicity", () => {
    expect(
      verifyDstInvariants({
        seed: 1,
        opsExecuted: 40,
        staleAttacksAttempted: 5,
        staleAttacksBlocked: 5,
        sideEffectsExecuted: 4,
        duplicateSideEffectsPrevented: 3,
        crashesSurvived: 2,
        activeOwnersViolationCount: 0,
        journalMonotonic: true,
      }).passed,
    ).toBe(true);

    const bad = verifyDstInvariants({
      seed: 2,
      opsExecuted: 40,
      staleAttacksAttempted: 5,
      staleAttacksBlocked: 4,
      sideEffectsExecuted: 4,
      duplicateSideEffectsPrevented: 0,
      crashesSurvived: 1,
      activeOwnersViolationCount: 1,
      journalMonotonic: false,
    });
    expect(bad.passed).toBe(false);
    expect(bad.violations).toHaveLength(3);
  });
});
