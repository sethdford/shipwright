import { describe, expect, test } from "bun:test";
import { complianceSha256Hex } from "./compliance-wots";
import {
  compileLedgerConservationSmt,
  evaluateMlReleaseGate,
  parseZ3ComplianceVerdict,
  signComplianceBundle,
  verifyComplianceBundle,
} from "./mlops-compliance";

describe("mlops-compliance (v16.0 Pack 6 — MLOps Gate & Regulated Compliance)", () => {
  test("approves statistically superior ML candidate and rejects silent arm drops or contamination", () => {
    const good = evaluateMlReleaseGate({
      modelId: "claude-routing-v16",
      baselineArms: ["swe-holdout", "security-redteam", "sql-migrations"],
      candidateArms: ["swe-holdout", "security-redteam", "sql-migrations"],
      holdoutContaminationRate: 0,
      pairedWins: 8,
      pairedLosses: 0,
      p99LatencyMs: 820,
      maxP99LatencyMs: 1200,
      costPer1kCents: 18,
      maxCostPer1kCents: 25,
    });
    expect(good.approved).toBe(true);
    expect(good.signTestP).toBeLessThan(0.01);

    const bad = evaluateMlReleaseGate({
      modelId: "cheating-model",
      baselineArms: ["swe-holdout", "security-redteam"],
      candidateArms: ["swe-holdout"],
      holdoutContaminationRate: 0.05,
      pairedWins: 3,
      pairedLosses: 3,
      p99LatencyMs: 1800,
      maxP99LatencyMs: 1200,
      costPer1kCents: 40,
      maxCostPer1kCents: 25,
    });
    expect(bad.approved).toBe(false);
    expect(bad.violations.length).toBe(5);
  });

  test("compiles ledger conservation SMT and verifies WOTS-signed SOC2/ISO/HIPAA bundle offline", () => {
    const smt = compileLedgerConservationSmt(
      [
        { account: "cash", debitCents: 50_000, creditCents: 0 },
        { account: "revenue", debitCents: 0, creditCents: 50_000 },
      ],
      10_000,
    );
    expect(smt).toContain("(assert (= sum_debits 50000))");
    expect(smt).toContain("(assert (= sum_credits 50000))");
    expect(parseZ3ComplianceVerdict(0, "unsat\n", "").proved).toBe(true);

    const bundle = signComplianceBundle(
      {
        organization: "shipwright-enterprise",
        releaseTag: "v16.0.0",
        mlGatePassed: true,
        financialConservationProved: true,
        controls: [
          {
            framework: "SOC2",
            controlId: "CC6.1",
            title: "Logical access & F10 fencing",
            passed: true,
            evidenceDigest: complianceSha256Hex("cc6.1"),
          },
          {
            framework: "ISO27001",
            controlId: "A.8.25",
            title: "Secure development & Z3 formal gates",
            passed: true,
            evidenceDigest: complianceSha256Hex("a8.25"),
          },
          {
            framework: "HIPAA",
            controlId: "164.312(b)",
            title: "Tamper-evident audit controls",
            passed: true,
            evidenceDigest: complianceSha256Hex("hipaa"),
          },
        ],
      },
      "comply-seed",
      "2026-12-22T00:00:00.000Z",
    );
    expect(verifyComplianceBundle(bundle).verified).toBe(true);

    const tampered = {
      ...bundle,
      claims: { ...bundle.claims, organization: "tampered-org" },
    };
    expect(verifyComplianceBundle(tampered).verified).toBe(false);
  });
});
