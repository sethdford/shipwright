import { describe, expect, it } from "bun:test";
import { assignCounterfactualCredit, type CausalSpan } from "./counterfactual-blame";
import { buildMaintainerProfile, scorePrTasteAlignment } from "./maintainer-taste";

describe("counterfactual multi-agent credit assignment (arXiv:2612.22657)", () => {
  it("attributes highest blame to the earliest non-nominal causal origin rather than the terminal symptom", () => {
    const spans: CausalSpan[] = [
      {
        spanId: "sp-plan",
        stage: "plan",
        actor: "planner",
        modelFamily: "claude",
        tool: "spec-compile",
        targetPath: "spec.md",
        outcome: "ok",
        anomalyScore: 0.05,
      },
      {
        spanId: "sp-build",
        parentSpanId: "sp-plan",
        stage: "build",
        actor: "builder",
        modelFamily: "sonnet",
        tool: "patch-apply",
        targetPath: "src/auth.ts",
        outcome: "warn",
        anomalyScore: 0.78,
      },
      {
        spanId: "sp-canary",
        parentSpanId: "sp-build",
        stage: "canary",
        actor: "deployer",
        modelFamily: "deterministic",
        tool: "canary-rollout",
        targetPath: "deploy/prod",
        outcome: "error",
        anomalyScore: 0.45,
      },
      {
        spanId: "sp-unrelated",
        stage: "docs",
        actor: "docbot",
        modelFamily: "haiku",
        tool: "docs-gen",
        targetPath: "README.md",
        outcome: "error",
        anomalyScore: 0.99,
      },
    ];

    const report = assignCounterfactualCredit("inc-42", spans, "sp-canary");
    expect(report.rootCauseSpanId).toBe("sp-build");
    expect(report.attributions).toHaveLength(3); // excludes unrelated span
    expect(report.attributions[0]?.spanId).toBe("sp-build");
    const sum = report.attributions.reduce((acc, a) => acc + a.responsibilityScore, 0);
    expect(sum).toBeGreaterThan(0.999);
    expect(sum).toBeLessThan(1.001);
    expect(report.recommendedFeedbackTarget).toBe("mgm_scaffold");
  });

  it("routes governance-stage failures to governance_rule feedback target", () => {
    const spans: CausalSpan[] = [
      {
        spanId: "sp-guard",
        stage: "guard-policy",
        actor: "guard",
        modelFamily: "z3",
        tool: "policy-eval",
        targetPath: "policy.json",
        outcome: "error",
        anomalyScore: 0.6,
      },
    ];
    const report = assignCounterfactualCredit("inc-99", spans, "sp-guard");
    expect(report.rootCauseSpanId).toBe("sp-guard");
    expect(report.recommendedFeedbackTarget).toBe("governance_rule");
  });
});

describe("maintainer mental modeling (SWE-Journey / ToM-SWE)", () => {
  it("learns median diff size, ADR requirement, naming preference, and rejected patterns", () => {
    const profile = buildMaintainerProfile("sethdford/shipwright", [
      {
        prId: "PR-1",
        acceptedNamingStyle: "camel",
        maxPreferredDiffLines: 220,
        requiresAdrOnArchChange: true,
        rejectedPatterns: ["any-cast", "console.log"],
      },
      {
        prId: "PR-2",
        acceptedNamingStyle: "camel",
        maxPreferredDiffLines: 260,
        requiresAdrOnArchChange: true,
        rejectedPatterns: ["any-cast"],
      },
      {
        prId: "PR-3",
        acceptedNamingStyle: "snake",
        maxPreferredDiffLines: 400,
        requiresAdrOnArchChange: false,
        rejectedPatterns: ["barrel-star-in-domain"],
      },
    ]);

    expect(profile.preferredNamingStyle).toBe("camel");
    expect(profile.maxPreferredDiffLines).toBe(260);
    expect(profile.requiresAdrOnArchChange).toBe(true);
    expect(profile.rejectedPatterns[0]).toBe("any-cast");

    const good = scorePrTasteAlignment(profile, {
      diffLines: 180,
      namingStyle: "camel",
      touchesArchitecture: true,
      includesAdr: true,
      detectedPatterns: [],
    });
    expect(good.aligned).toBe(true);
    expect(good.score).toBe(100);

    const bad = scorePrTasteAlignment(profile, {
      diffLines: 450,
      namingStyle: "snake",
      touchesArchitecture: true,
      includesAdr: false,
      detectedPatterns: ["any-cast"],
    });
    expect(bad.aligned).toBe(false);
    expect(bad.violations).toContain("diff_too_large");
    expect(bad.violations).toContain("naming_style_mismatch");
    expect(bad.violations).toContain("missing_adr");
    expect(bad.violations).toContain("rejected_pattern_present");
    expect(bad.score).toBeLessThan(20);
  });
});
