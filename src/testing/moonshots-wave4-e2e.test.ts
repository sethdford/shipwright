import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { verifyFinancialLedgerBatch } from "../contexts/governance";
import { buildTrustFeedSnapshot, verifyTrustFeedSnapshot } from "../contexts/observability";
import { verifySneakernetBundle, verifySovereignM4Config } from "../contexts/platform";
import { verifyAiAppRollout, verifyHwOrContractArtifact } from "../contexts/quality";
import { sha256Hex } from "../shared/kernel/sha256";
import { solverAnswer } from "../shared/kernel/solver";

function runZ3(smt2: string): "sat" | "unsat" | "unknown" {
  const res = spawnSync("z3", ["-in"], { input: smt2, encoding: "utf8", timeout: 15_000 });
  return solverAnswer(res.stdout ?? "");
}

describe("Wave 4 Moonshots 16-20: Universal Control Plane & Verticals E2E", () => {
  test("M16 HW/Firmware/Smart-Contract Pack: passes clean Solidity + Z3 UNSAT; catches CEI reentrancy & Verilog race", () => {
    const cleanSol = verifyHwOrContractArtifact({
      filePath: "Vault.sol",
      language: "solidity",
      source:
        'function withdraw(uint a) external { balances[msg.sender] -= a; (bool ok,) = msg.sender.call{value:a}(""); require(ok); }',
    });
    expect(cleanSol.passed).toBe(true);
    expect(runZ3(cleanSol.invariantSmt2)).toBe("unsat");

    const vulnSol = verifyHwOrContractArtifact({
      filePath: "BadVault.sol",
      language: "solidity",
      source:
        'function withdraw(uint a) external { (bool ok,) = msg.sender.call{value:a}(""); balances[msg.sender] -= a; }',
    });
    expect(vulnSol.passed).toBe(false);
    expect(vulnSol.findings[0]).toContain("SOL-03");

    const badRtl = verifyHwOrContractArtifact({
      filePath: "alu.sv",
      language: "verilog",
      source: "always @(posedge clk) begin q = d; end",
    });
    expect(badRtl.passed).toBe(false);
  });

  test("M17 Financial Ledger Pack: Z3 proves double-entry UNSAT conservation; blocks imbalance & SOX self-approval", () => {
    const ok = verifyFinancialLedgerBatch(
      [
        {
          txId: "tx-1",
          idempotencyKey: "idem-1",
          preparerId: "alice",
          approverId: "bob",
          legs: [
            { account: "cash", side: "debit", amountCents: 250_000 },
            { account: "revenue", side: "credit", amountCents: 250_000 },
          ],
        },
      ],
      { dualControlThresholdCents: 100_000, requireIntegerCents: true },
    );
    expect(ok.passed).toBe(true);
    expect(runZ3(ok.conservationSmt2)).toBe("unsat");

    // Hostile: SOX self-approval + imbalance
    const bad = verifyFinancialLedgerBatch(
      [
        {
          txId: "tx-2",
          idempotencyKey: "idem-2",
          preparerId: "alice",
          approverId: "alice",
          legs: [
            { account: "cash", side: "debit", amountCents: 250_000 },
            { account: "revenue", side: "credit", amountCents: 249_999 },
          ],
        },
      ],
      { dualControlThresholdCents: 100_000, requireIntegerCents: true },
    );
    expect(bad.passed).toBe(false);
    expect(runZ3(bad.conservationSmt2)).toBe("sat");
  });

  test("M18 AI/LLM App Verification Pack: passes safe rollout; blocks unredacted PII to external LLM & eval regression", () => {
    const policy = {
      minRedTeamResistanceRate: 0.95,
      maxEvalRegression: 0.01,
      maxCostPer1kUsd: 2.0,
      maxP95LatencyMs: 1200,
    };
    const ok = verifyAiAppRollout(
      {
        releaseId: "prompt-v19",
        datasets: [
          {
            datasetId: "docs",
            sensitivity: "pii-restricted",
            redacted: true,
            targetSink: "external-llm",
          },
        ],
        redTeamProbes: Array.from({ length: 20 }, (_, i) => ({
          probeId: `p${i}`,
          category: "prompt-injection",
          resisted: true,
        })),
        baselineEvalScore: 0.91,
        candidateEvalScore: 0.92,
        candidateCostPer1kUsd: 1.1,
        candidateP95LatencyMs: 800,
      },
      policy,
    );
    expect(ok.passed).toBe(true);

    const leak = verifyAiAppRollout(
      {
        releaseId: "prompt-leak",
        datasets: [
          {
            datasetId: "crm-pii",
            sensitivity: "pii-restricted",
            redacted: false,
            targetSink: "external-llm",
          },
        ],
        redTeamProbes: [{ probeId: "p1", category: "pii-exfil", resisted: false }],
        baselineEvalScore: 0.91,
        candidateEvalScore: 0.85,
        candidateCostPer1kUsd: 3.5,
        candidateP95LatencyMs: 1800,
      },
      policy,
    );
    expect(leak.passed).toBe(false);
    expect(leak.violations.length).toBeGreaterThanOrEqual(4);
  });

  test("M19 M4 Sovereign Air-Gap Mode: verifies offline mirrors & sneakernet bundle; blocks external egress URLs", () => {
    const digest = sha256Hex("bun-1.2.14-offline-tarball");
    const ok = verifySovereignM4Config(
      {
        deploymentMode: "M4-sovereign",
        inferenceEndpoint: "http://127.0.0.1:8000/v1",
        configuredEgressUrls: ["http://10.0.0.5:5432"],
        offlineMirrors: [{ artifact: "bun", expectedSha256: digest, observedSha256: digest }],
        hsmKeyId: "hsm-slot-01",
        networkEgressDisabled: true,
      },
      [sha256Hex("receipt-1")],
      "2026-12-26T16:00:00Z",
    );
    expect(ok.compliant).toBe(true);
    expect(ok.bundle).not.toBeNull();
    expect(ok.bundle && verifySneakernetBundle(ok.bundle)).toBe(true);
    // Hostile: tampered sneakernet bundle fails
    expect(ok.bundle && verifySneakernetBundle({ ...ok.bundle, hsmKeyId: "evil-hsm" })).toBe(false);

    // Hostile: public internet endpoint rejected
    const leak = verifySovereignM4Config(
      {
        deploymentMode: "M4-sovereign",
        inferenceEndpoint: "https://api.openai.com/v1",
        configuredEgressUrls: [],
        offlineMirrors: [{ artifact: "bun", expectedSha256: digest, observedSha256: digest }],
        hsmKeyId: "hsm-slot-01",
        networkEgressDisabled: true,
      },
      [],
      "2026-12-26T16:00:00Z",
    );
    expect(leak.compliant).toBe(false);
  });

  test("M20 Live Cryptographic Trust Feed: valid snapshot verifies & tampered control/grade fails closed", () => {
    const snap = buildTrustFeedSnapshot({
      org: "sethdford",
      repo: "shipwright",
      version: "19.0.0",
      generatedAtIso: "2026-12-26T16:00:00Z",
      c2spCheckpointRoot: sha256Hex("c2sp-root"),
      witnessQuorumMet: true,
      starkTraceRoot: sha256Hex("stark-root"),
      doraGrade: "Elite",
      defectEscapeRatePct: 0.4,
      controls: [
        {
          framework: "SOC2",
          controlId: "CC6.1",
          status: "pass",
          evidenceDigest: sha256Hex("ev-1"),
        },
        {
          framework: "FedRAMP",
          controlId: "SI-7",
          status: "pass",
          evidenceDigest: sha256Hex("ev-2"),
        },
      ],
    });
    expect(snap.postureVerified).toBe(true);
    expect(verifyTrustFeedSnapshot(snap).verified).toBe(true);

    const tampered = { ...snap, defectEscapeRatePct: 0.0 };
    expect(verifyTrustFeedSnapshot(tampered).verified).toBe(false);
  });
});
