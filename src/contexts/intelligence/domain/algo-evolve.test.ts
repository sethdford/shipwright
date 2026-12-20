import { describe, expect, it } from "bun:test";
import {
  evaluateAlgorithmCandidate,
  selectBestEquivalentCandidate,
  verifyBehavioralEquivalence,
} from "./algo-evolve";

describe("AlphaEvolve equivalence-proved algorithmic evolution (arXiv:2611.26171)", () => {
  it("proves exact behavioral equivalence across values and error parity", () => {
    const baseline = (nums: number[]): number => {
      if (nums.length === 0) throw new RangeError("empty");
      return [...nums].sort((a, b) => a - b)[nums.length - 1] as number;
    };
    const linearMax = (nums: number[]): number => {
      if (nums.length === 0) throw new RangeError("empty");
      let best = nums[0] as number;
      for (let i = 1; i < nums.length; i += 1) {
        if ((nums[i] as number) > best) best = nums[i] as number;
      }
      return best;
    };
    const buggyMax = (nums: number[]): number => (nums.length === 0 ? 0 : Math.max(...nums));

    const cases = [[], [1], [-5, -2, -10], [3, 99, 4, 42]];
    const ok = verifyBehavioralEquivalence(baseline, linearMax, cases);
    expect(ok.equivalent).toBe(true);
    expect(ok.checkedCount).toBe(4);

    const bad = verifyBehavioralEquivalence(baseline, buggyMax, cases);
    expect(bad.equivalent).toBe(false);
    expect(bad.firstCounterexample?.index).toBe(0);
    expect(bad.firstCounterexample?.expected).toBe("err:RangeError");
    expect(bad.firstCounterexample?.actual).toBe("ok:0");
  });

  it("hard-vetoes faster non-equivalent candidates and selects Pareto-optimal equivalent winner", () => {
    const baseline = { latencyMs: 100, memoryKb: 512 };
    const report = selectBestEquivalentCandidate(
      [
        {
          id: "fast-buggy",
          label: "10x faster but wrong",
          equivalent: false,
          checkedCases: 100,
          latencyMs: 10,
          memoryKb: 256,
        },
        {
          id: "mem-hog",
          label: "3x faster but +80% RAM",
          equivalent: true,
          checkedCases: 100,
          latencyMs: 33,
          memoryKb: 920,
          maxAcceptableMemoryIncreasePct: 25,
        },
        {
          id: "pareto-winner",
          label: "2.5x faster and -20% RAM",
          equivalent: true,
          checkedCases: 100,
          latencyMs: 40,
          memoryKb: 410,
        },
        {
          id: "modest-ok",
          label: "1.2x faster",
          equivalent: true,
          checkedCases: 100,
          latencyMs: 83,
          memoryKb: 512,
        },
      ],
      baseline,
    );

    expect(report.winnerId).toBe("pareto-winner");
    expect(report.baselineKept).toBe(false);
    expect(report.eligibleCount).toBe(2);
    const vetoed = report.evaluations.find((e) => e.id === "fast-buggy");
    expect(vetoed?.eligible).toBe(false);
    expect(vetoed?.vetoReason).toBe("equivalence_failed");
    const memVetoed = evaluateAlgorithmCandidate(
      {
        id: "mem-hog",
        label: "hog",
        equivalent: true,
        checkedCases: 50,
        latencyMs: 50,
        memoryKb: 900,
      },
      baseline,
    );
    expect(memVetoed.vetoReason).toBe("memory_regression");
  });
});
