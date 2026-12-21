import { describe, expect, test } from "bun:test";
import { measureAttemptHomogenization, selectExecutionTopology } from "./topology-selector";

describe("Difficulty-Aware Topology Selector & Anti-Homogenization (arXiv:2609.13890)", () => {
  test("selects single agent for simple tasks and scales smoothly to blackboard/wave_campaign", () => {
    const simple = selectExecutionTopology({
      estimatedFiles: 1,
      astCouplingDegree: 1,
      ambiguityScore: 0.1,
      ledgerPriorPassRate: 0.95,
      budgetUsd: 5,
    });
    expect(simple.topology).toBe("single");
    expect(simple.workers).toBe(1);

    const complex = selectExecutionTopology({
      estimatedFiles: 8,
      astCouplingDegree: 9,
      ambiguityScore: 0.65,
      ledgerPriorPassRate: 0.3,
      budgetUsd: 25,
    });
    expect(["blackboard_swarm", "wave_campaign"]).toContain(complex.topology);
    expect(complex.workers).toBe(4);
  });

  test("detects homogenized duplicate parallel attempts and emits orthogonal re-seed directives", () => {
    const report = measureAttemptHomogenization([
      {
        attemptId: "a1",
        strategy: "default",
        diffText: "const retries = Math.max(0, n); return retries;",
      },
      {
        attemptId: "a2",
        strategy: "default",
        diffText: "const retries = Math.max(0, n); return retries;",
      },
      {
        attemptId: "a3",
        strategy: "state-machine",
        diffText: "if (state.phase === 'idle') throw new RangeError('neg');",
      },
    ]);
    expect(report.homogenized).toBe(true);
    expect(report.redundantPairs).toHaveLength(1);
    expect(report.redundantPairs[0]).toMatchObject({ a: "a1", b: "a2", jaccardSimilarity: 1 });
    expect(report.reseedDirectives[0]).toContain("re-seed a2");
  });
});
