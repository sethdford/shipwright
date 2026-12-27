import { describe, expect, test } from "bun:test";
import { type ProofReceipt, renderPrBodyWithProof } from "../domain/proof-receipt";
import { evaluatePipelineV6Governance, parseFormalProofArtifact } from "./pipeline-stage-v6";

describe("Pipeline v6.0 live governance & formal proof wiring", () => {
  test("parses both flat Z3 certificates and nested spec-synth reports", () => {
    const flat = JSON.stringify({ solver: "z3", proved: 3, counterexamples: 0, verdict: "proved" });
    expect(parseFormalProofArtifact(flat)).toEqual({
      solver: "z3",
      proved: 3,
      counterexamples: 0,
      verdict: "proved",
    });

    const nestedSynth = JSON.stringify({
      sourcePath: "src/math.ts",
      functionsAnalyzed: 2,
      certificate: {
        schema: 1,
        solver: "z3",
        proved: 1,
        counterexamples: 1,
        verdict: "counterexample",
      },
    });
    expect(parseFormalProofArtifact(nestedSynth)).toEqual({
      solver: "z3",
      proved: 1,
      counterexamples: 1,
      verdict: "counterexample",
    });
  });

  test("evaluates clean vs tampered diffs through live RefineAct + Dim-Factory Escalation", () => {
    const cleanDiff = [
      "diff --git a/src/math.ts b/src/math.ts",
      "+++ b/src/math.ts",
      "+export const clamp = (x: number) => Math.max(0, Math.min(100, x));",
    ].join("\n");
    const cleanGov = evaluatePipelineV6Governance({
      diff: cleanDiff,
      goal: "Add bounded clamp helper",
      formalProof: { solver: "z3", proved: 1, counterexamples: 0, verdict: "proved" },
      hasDigests: true,
      appProofPassed: true,
    });
    expect(cleanGov.refineActClean).toBe(true);
    expect(cleanGov.refineActViolations).toEqual([]);
    expect(cleanGov.autonomyTier).toBe("auto_merge");

    const badDiff = [
      "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
      "+++ b/.github/workflows/ci.yml",
      "+run: echo tampered",
    ].join("\n");
    const blockedGov = evaluatePipelineV6Governance({
      diff: badDiff,
      goal: "Refactor CI",
      hasDigests: true,
      appProofPassed: true,
    });
    expect(blockedGov.refineActClean).toBe(false);
    expect(blockedGov.refineActViolations.some((v) => v.includes("protected-path-write"))).toBe(
      true,
    );
    expect(blockedGov.autonomyTier).toBe("hard_block");
  });

  test("renders RefineAct & Dim-Factory Autonomy Tier inside PR ProofReceipt body", () => {
    const receipt: ProofReceipt = {
      schema: 1,
      runId: "run-v6",
      issueNumber: "99",
      branch: "feat/v6",
      baseBranch: "main",
      commitSha: "1234567890abcdef",
      generatedAt: "2026-12-19T00:00:00Z",
      sizing: { tier: "S", topology: "solo", roles: ["builder"], attempts: 1 },
      verification: {
        testCommand: "bun test",
        testsPassed: true,
        diffAuditPassed: true,
        diffBlocking: [],
        reviewApproved: true,
        appProofStatus: "pass",
      },
      v6Governance: {
        refineActClean: true,
        refineActViolations: [],
        autonomyTier: "auto_merge",
        autonomyRiskScore: 12,
      },
    };
    const md = renderPrBodyWithProof({
      goal: "Wire v6 governance",
      issueNumber: "99",
      planSummary: "",
      teamPlan: null,
      receipt,
      reviewSummary: "Approved",
      appProofSection: "",
    });
    expect(md).toContain("**RefineAct Action Guard:** CLEAN");
    expect(md).toContain("**Dim-Factory Autonomy Tier:** `AUTO_MERGE` (risk=12/100)");
  });
});
