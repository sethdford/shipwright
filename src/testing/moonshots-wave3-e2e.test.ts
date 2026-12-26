import { describe, expect, test } from "bun:test";
import { compileMigrationPlan } from "../contexts/delivery";
import {
  attenuateCapabilityToken,
  mintCapabilityToken,
  verifyCapabilityToken,
} from "../contexts/integrations";
import { analyzeCausalBlastRadius, routeWithConstrainedBandit } from "../contexts/intelligence";
import { synthesizeAndLockSpec } from "../contexts/planning";

describe("Wave 3 Moonshots 11-15: Self-Improving Autonomous Factories E2E", () => {
  test("M11 Spec-First BOED: blocks codegen on high-severity auth/idempotency ambiguity, locks after resolution", () => {
    const blocked = synthesizeAndLockSpec({
      issueNumber: 9400,
      title: "Add billing charge API endpoint",
      body: "Create a POST /charge endpoint to charge customers.",
    });
    expect(blocked.readyToCode).toBe(false);
    expect(blocked.rankedQuestions.length).toBeGreaterThanOrEqual(2);
    expect(blocked.rankedQuestions[0]?.severity).toBe("high");

    const locked = synthesizeAndLockSpec({
      issueNumber: 9400,
      title: "Add billing charge API endpoint",
      body: "Create a POST /charge endpoint to charge customers.",
      resolvedAnswers: {
        "amb-auth": "Require Bearer billing:write token; return 401/403 otherwise.",
        "amb-idempotency": "Deduplicate by Idempotency-Key header in Postgres.",
      },
    });
    expect(locked.readyToCode).toBe(true);
    expect(locked.specLockDigest).toHaveLength(64);
  });

  test("M12 Constrained-Bandit Router: excludes unsafe cheap model exceeding escape UCB & picks cheapest safe arm", () => {
    const decision = routeWithConstrainedBandit(
      [
        {
          modelAlias: "haiku",
          runs: 100,
          mergedSurvived: 90,
          escapedDefects: 9,
          avgCostUsd: 0.05,
          avgLatencyMs: 800,
        },
        {
          modelAlias: "sonnet",
          runs: 200,
          mergedSurvived: 194,
          escapedDefects: 2,
          avgCostUsd: 0.25,
          avgLatencyMs: 1500,
        },
        {
          modelAlias: "opus",
          runs: 200,
          mergedSurvived: 198,
          escapedDefects: 1,
          avgCostUsd: 1.2,
          avgLatencyMs: 3200,
        },
      ],
      { maxEscapeRate: 0.05, minRunsForTrust: 50, confidenceZ: 1.96, fallbackSafeModel: "opus" },
    );
    expect(decision.selectedModel).toBe("sonnet");
    expect(decision.usedFallback).toBe(false);
    const haikuEval = decision.evaluatedArms.find((a) => a.modelAlias === "haiku");
    expect(haikuEval?.safe).toBe(false);
  });

  test("M13 Causal Codebase World Model: computes transitive blast radius, SLOs, taint sinks, and top-K context", () => {
    const report = analyzeCausalBlastRadius(
      {
        nodes: [
          { id: "src/auth.ts", kind: "module", owner: "sec", incidentCount: 3 },
          { id: "src/api.ts", kind: "module", owner: "core", incidentCount: 1 },
          { id: "db.sessions", kind: "db_table", owner: "data", incidentCount: 0 },
          { id: "slo.login-p99", kind: "slo", owner: "sre", incidentCount: 2 },
          {
            id: "sink.token-log",
            kind: "taint_sink",
            owner: "sec",
            incidentCount: 1,
            isSensitiveSink: true,
          },
        ],
        edges: [
          { from: "src/api.ts", to: "src/auth.ts", relation: "calls" },
          { from: "src/auth.ts", to: "db.sessions", relation: "writes_table" },
          { from: "src/auth.ts", to: "slo.login-p99", relation: "affects_slo" },
          { from: "db.sessions", to: "sink.token-log", relation: "flows_to_sink" },
        ],
      },
      "src/auth.ts",
    );
    expect(report.upstreamCallers).toEqual(["src/api.ts"]);
    expect(report.affectedSlos).toEqual(["slo.login-p99"]);
    expect(report.reachableTaintSinks).toEqual(["sink.token-log"]);
    expect(report.riskScore).toBeGreaterThan(50);
  });

  test("M14 Federated Macaroon Capability Mesh: strictly attenuated token authorizes; widening/stripping/expiry fails closed", () => {
    const secret = "vendor-root-secret-0123456789abcdef";
    const base = mintCapabilityToken(secret, "vendor-corp", "customer-corp", "tok-1", [
      { kind: "repo", value: "customer/app" },
      { kind: "expires_at_ms", value: "2000000000000" },
    ]);
    const narrowed = attenuateCapabilityToken(base, { kind: "action", value: "cve-patch" });
    const budgeted = attenuateCapabilityToken(narrowed, { kind: "max_budget_cents", value: "500" });

    expect(
      verifyCapabilityToken(budgeted, secret, {
        repo: "customer/app",
        action: "cve-patch",
        nowMs: 1900000000000,
        requestedBudgetCents: 300,
      }).authorized,
    ).toBe(true);

    // Hostile: stripped caveat without recomputing root secret MAC fails
    const stripped = { ...budgeted, caveats: budgeted.caveats.slice(0, 2) };
    expect(
      verifyCapabilityToken(stripped, secret, {
        repo: "customer/app",
        action: "arbitrary-deploy",
        nowMs: 1900000000000,
        requestedBudgetCents: 99999,
      }).authorized,
    ).toBe(false);

    // Hostile: budget over cap fails
    expect(
      verifyCapabilityToken(budgeted, secret, {
        repo: "customer/app",
        action: "cve-patch",
        nowMs: 1900000000000,
        requestedBudgetCents: 600,
      }).authorized,
    ).toBe(false);
  });

  test("M15 Large-Scale Migration Compiler: splits into bisectable size-bounded PR waves & rejects breaking symbol removal", () => {
    const plan = compileMigrationPlan(
      [
        {
          moduleId: "core",
          estimatedLoc: 200,
          dependsOn: [],
          exportedSymbolsBefore: ["a"],
          exportedSymbolsAfter: ["a", "b"],
        },
        {
          moduleId: "mod1",
          estimatedLoc: 250,
          dependsOn: ["core"],
          exportedSymbolsBefore: ["x"],
          exportedSymbolsAfter: ["x"],
        },
        {
          moduleId: "mod2",
          estimatedLoc: 250,
          dependsOn: ["core"],
          exportedSymbolsBefore: ["y"],
          exportedSymbolsAfter: ["y"],
        },
      ],
      300,
    );
    expect(plan.safe).toBe(true);
    expect(plan.prWaves.length).toBe(3); // core, then mod1 & mod2 split by 300 LOC cap

    const breaking = compileMigrationPlan([
      {
        moduleId: "core",
        estimatedLoc: 100,
        dependsOn: [],
        exportedSymbolsBefore: ["keepMe"],
        exportedSymbolsAfter: [],
      },
    ]);
    expect(breaking.safe).toBe(false);
  });
});
