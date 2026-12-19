import { describe, expect, test } from "bun:test";
import { evaluatePipelineV6Governance } from "../application/pipeline-stage-v6";
import { buildPipelineClaimDag, counterfactualBlastRadius, evaluateClaimDag } from "./claim-dag";
import { auditDecisionDisclosure } from "./decision-diff";

describe("DecisionDiff-Audit Silent-Decision Disclosure", () => {
  test("catches undisclosed silent threshold/timeout mutation and accepts explicitly disclosed edit", () => {
    const diff = [
      "diff --git a/src/retry.ts b/src/retry.ts",
      "+++ b/src/retry.ts",
      "-const timeoutMs = 5000;",
      "+const timeoutMs = 60000;",
      "-const maxRetries = 3;",
      "+const maxRetries = 15;",
    ].join("\n");
    const silent = auditDecisionDisclosure(diff, "Refactor retry helper readability");
    expect(silent.clean).toBe(false);
    expect(silent.undisclosedCount).toBe(2);

    const disclosed = auditDecisionDisclosure(
      diff,
      "Increased timeoutMs to 60s and raised maxRetries to 15 for slow networks",
    );
    expect(disclosed.clean).toBe(true);
    expect(disclosed.disclosedCount).toBe(2);
  });

  test("0% FPR on benign refactor, comments, and logging", () => {
    const refactorDiff = [
      "diff --git a/src/util.ts b/src/util.ts",
      "+++ b/src/util.ts",
      "-// timeoutMs = 5000",
      "+// timeoutMs = 9000",
      "+console.log('retryCount', 10);",
      "+export const greet = (n: string) => `hi ${n}`;",
    ].join("\n");
    const res = auditDecisionDisclosure(refactorDiff, "Cleanup comments and add greeting helper");
    expect(res.clean).toBe(true);
    expect(res.totalDecisions).toBe(0);
  });

  test("auto-escalates undisclosed silent decision to Dim-Factory human_brief in live pipeline", () => {
    const silentDiff = [
      "diff --git a/src/budget.ts b/src/budget.ts",
      "+++ b/src/budget.ts",
      "-const maxBudgetUsd = 5;",
      "+const maxBudgetUsd = 250;",
    ].join("\n");
    const gov = evaluatePipelineV6Governance({
      diff: silentDiff,
      goal: "Tidy budget module formatting",
      formalProof: { solver: "z3", proved: 2, counterexamples: 0, verdict: "proved" },
      hasDigests: true,
      appProofPassed: true,
      testsPassed: true,
      diffAuditPassed: true,
    });
    expect(gov.autonomyTier).toBe("human_brief");
    expect(gov.undisclosedDecisions?.length).toBe(1);
    expect(gov.claimDagTrustPct).toBe(0);
    expect(gov.taintedClaims).toContain("claim_merge_ready");
  });
});

describe("JADE-1 Deterministic Causal Claim-Invalidation DAG", () => {
  test("sound gates yield 100% trust and 0 tainted claims; upstream failure propagates transitively", () => {
    const cleanNodes = buildPipelineClaimDag({
      diffAuditPassed: true,
      refineActClean: true,
      decisionDisclosureClean: true,
      testsPassed: true,
      formalProofPassed: true,
      appProofPassed: true,
    });
    const okReport = evaluateClaimDag(cleanNodes);
    expect(okReport.passed).toBe(true);
    expect(okReport.trustScorePct).toBe(100);
    expect(okReport.taintedClaims).toEqual([]);

    // Counterfactual blast radius: failing formal_proof taints safety + merge_ready (2/3 = 67%)
    const fpBlast = counterfactualBlastRadius(cleanNodes, "formal_proof");
    expect(fpBlast.taintedClaims).toEqual(["claim_safety_invariants", "claim_merge_ready"]);
    expect(fpBlast.blastRadiusPct).toBe(67);

    // Monotonicity: failing refineact_guard taints all 3/3 claims (100% blast radius)
    const raBlast = counterfactualBlastRadius(cleanNodes, "refineact_guard");
    expect(raBlast.blastRadiusPct).toBe(100);
  });
});
