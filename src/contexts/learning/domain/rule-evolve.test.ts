import { describe, expect, test } from "bun:test";
import {
  decideRulePromotion,
  estimateRuleTokens,
  proposeRuleMutations,
  type RulePool,
} from "./rule-evolve";

function samplePool(): RulePool {
  const bloatedBody =
    "Always write clean functions with explicit types. Furthermore, remember that verbose essays inside coding rule files consume massive context tokens on every turn without adding actionable constraint value to the builder.";
  return {
    version: 1,
    maxTokens: 95,
    rules: [
      {
        id: "safety-f9-no-token",
        title: "Never expose GH_TOKEN to agents",
        body: "Agents never receive GH_TOKEN or bypassPermissions (F9).",
        category: "safety",
        protected: true,
        wins: 12,
        tokens: 20,
      },
      {
        id: "style-bloated",
        title: "Verbose style essay",
        body: bloatedBody,
        category: "style",
        wins: 4,
        tokens: estimateRuleTokens(`Verbose style essay ${bloatedBody}`),
      },
      {
        id: "stale-zero-wins",
        title: "Zero-win legacy rule",
        body: "Legacy heuristic that never improved pass rate across 50 runs.",
        category: "style",
        wins: 0,
        tokens: 45,
      },
    ],
  };
}

describe("RuleEvolve Eval-Ratcheted Self-Evolving Coding Rules (arXiv:2610.00650)", () => {
  test("adds recurring failure rules, compresses bloated rules, and prunes low-value rules while preserving protected rules", () => {
    const pool = samplePool();
    const proposal = proposeRuleMutations(pool, [
      { kind: "fence_violation:F10", count: 4, sample: "Missing FenceToken on GitHub write." },
      { kind: "one-off-noise", count: 1, sample: "Ignore single occurrence" },
    ]);

    expect(
      proposal.mutations.some((m) => m.op === "add" && m.ruleId === "auto-fence-violation-f10"),
    ).toBe(true);
    expect(
      proposal.mutations.some((m) => m.op === "compress" && m.ruleId === "style-bloated"),
    ).toBe(true);
    expect(proposal.mutations.some((m) => m.op === "prune" && m.ruleId === "stale-zero-wins")).toBe(
      true,
    );
    expect(proposal.totalTokensAfter).toBeLessThanOrEqual(pool.maxTokens);
    expect(proposal.candidatePool.rules.some((r) => r.id === "safety-f9-no-token")).toBe(true);
    expect(proposal.candidatePool.rules.some((r) => r.id === "auto-one-off-noise")).toBe(false);
  });

  test("decideRulePromotion fails closed on unaccepted ratchet, over-budget pool, or missing protected rule", () => {
    const incumbent = samplePool();
    const proposal = proposeRuleMutations(incumbent, [
      { kind: "test-timeout", count: 3, sample: "Pass explicit timeoutMs to BunProcessRunner." },
    ]);

    const deniedRatchet = decideRulePromotion(incumbent, proposal.candidatePool, false);
    expect(deniedRatchet.promoted).toBe(false);
    expect(deniedRatchet.reasons[0]).toContain("eval ratchet");

    const accepted = decideRulePromotion(incumbent, proposal.candidatePool, true);
    expect(accepted.promoted).toBe(true);

    const strippedSafety: RulePool = {
      ...proposal.candidatePool,
      rules: proposal.candidatePool.rules.filter((r) => !r.protected),
    };
    const deniedSafety = decideRulePromotion(incumbent, strippedSafety, true);
    expect(deniedSafety.promoted).toBe(false);
    expect(deniedSafety.reasons.some((r) => r.includes("protected safety rule"))).toBe(true);
  });
});
