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

  test("ADVERSARIAL: comment-disguised and diff-header-wrapped clones STILL score 1.0 Jaccard", () => {
    const report = measureAttemptHomogenization([
      {
        attemptId: "a1",
        strategy: "minimal-local-fix",
        diffText: [
          "diff --git a/src/retry.ts b/src/retry.ts",
          "index 1111111..2222222 100644",
          "--- a/src/retry.ts",
          "+++ b/src/retry.ts",
          "@@ -1,2 +1,3 @@",
          "+// Attempt one explanation with unique tokens alpha beta gamma",
          "+export function backoff(n: number) { return Math.min(30000, 100 * 2 ** n); }",
        ].join("\n"),
      },
      {
        attemptId: "a2",
        strategy: "contract-first-refactor",
        diffText: [
          "diff --git a/src/retry.ts b/src/retry.ts",
          "index 9999999..aaaaaaa 100644",
          "--- a/src/retry.ts",
          "+++ b/src/retry.ts",
          "@@ -10,4 +10,6 @@",
          "+/* Completely different multi-line comment to evade naive token shingling",
          "+   with lots of unrelated decoy words zeta theta omega */",
          "+export function backoff(n: number) { return Math.min(30000, 100 * 2 ** n); }",
        ].join("\n"),
      },
    ]);
    expect(report.homogenized).toBe(true);
    expect(report.maxSimilarity).toBe(1);
    expect(report.redundantPairs).toHaveLength(1);
    expect(report.reseedDirectives[0]).toContain("re-seed a2");
  });

  test("ADVERSARIAL: NaN and Infinity signals fail safely without producing NaN difficulty", () => {
    const res = selectExecutionTopology({
      estimatedFiles: Number.NaN,
      astCouplingDegree: Number.POSITIVE_INFINITY,
      ambiguityScore: Number.NaN,
      ledgerPriorPassRate: Number.NaN,
      budgetUsd: Number.NaN,
    });
    expect(Number.isFinite(res.difficultyScore)).toBe(true);
    expect(res.difficultyScore).toBeGreaterThanOrEqual(45);
    expect(res.topology).toBe("single"); // NaN budget fails safely to 0 (< 1.5)
  });

  test("RED-TEAM M1: preserves https:// URLs, distinguishes inverted operators (< vs >), and catches variable-renamed clones", () => {
    const urls = measureAttemptHomogenization([
      {
        attemptId: "a1",
        strategy: "s1",
        diffText: 'const u = "https://example.com/a"; if (x < 0) return alpha(u);',
      },
      {
        attemptId: "a2",
        strategy: "s2",
        diffText: 'const u = "https://other.org/b"; throw new RangeError("bad");',
      },
    ]);
    expect(urls.homogenized).toBe(false);

    const inverted = measureAttemptHomogenization([
      { attemptId: "a1", strategy: "s1", diffText: "if (a < b) return a;" },
      { attemptId: "a2", strategy: "s2", diffText: "if (a > b) return a;" },
    ]);
    expect(inverted.homogenized).toBe(false);

    const renamed = measureAttemptHomogenization([
      {
        attemptId: "a1",
        strategy: "minimal-local-fix",
        diffText: "const retries = Math.max(0, limit); return retries;",
      },
      {
        attemptId: "a2",
        strategy: "minimal-local-fix",
        diffText: "const attempts = Math.max(0, cap); return attempts;",
      },
      {
        attemptId: "a3",
        strategy: "minimal-local-fix",
        diffText: "const count = Math.max(0, maxVal); return count;",
      },
    ]);
    expect(renamed.homogenized).toBe(true);
    expect(renamed.maxSimilarity).toBe(1);
    // Deduplicated per target attemptId (a2 once, a3 once — NOT duplicated!)
    expect(renamed.reseedDirectives).toHaveLength(2);
    expect(renamed.reseedDirectives.every((d) => !d.includes("'minimal-local-fix'"))).toBe(true);
  });
});
