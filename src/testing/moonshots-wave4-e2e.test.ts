import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { verifyFinancialLedgerBatch } from "../contexts/governance";
import { verifyAiAppRollout, verifyHwOrContractArtifact } from "../contexts/quality";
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
});
