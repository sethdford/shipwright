/**
 * Shipwright v19.0 (ADR-0073): Wave 3 & Wave 4 demo checks (M11-M20).
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { provesUnsat } from "../../../shared/kernel/solver";
import { compileMigrationPlan } from "../../delivery";
import { verifyFinancialLedgerBatch } from "../../governance";
import {
  attenuateCapabilityToken,
  mintCapabilityToken,
  verifyCapabilityToken,
} from "../../integrations";
import { analyzeCausalBlastRadius, routeWithConstrainedBandit } from "../../intelligence";
import { buildTrustFeedSnapshot, verifyTrustFeedSnapshot } from "../../observability";
import { synthesizeAndLockSpec } from "../../planning";
import { verifyAiAppRollout, verifyHwOrContractArtifact } from "../../quality";
import { verifySneakernetBundle, verifySovereignM4Config } from "../domain/sovereign-mode";
import type { MoonshotCheckResult } from "./moonshots-w1";

function checkM12(): MoonshotCheckResult {
  const arms = [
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
      mergedSurvived: 195,
      escapedDefects: 2,
      avgCostUsd: 0.25,
      avgLatencyMs: 1400,
    },
  ];
  const m12 = routeWithConstrainedBandit(arms, {
    maxEscapeRate: 0.05,
    minRunsForTrust: 50,
    confidenceZ: 1.96,
    fallbackSafeModel: "opus",
  });
  return {
    id: "M12",
    wave: 3,
    name: "Constrained-Bandit Router",
    passed: m12.selectedModel === "sonnet",
    detail: `selected=${m12.selectedModel}`,
  };
}

function checkM13AndM14(): [MoonshotCheckResult, MoonshotCheckResult] {
  const graph = {
    nodes: [
      { id: "a.ts", kind: "module" as const, owner: "core", incidentCount: 1 },
      { id: "slo.1", kind: "slo" as const, owner: "sre", incidentCount: 0 },
    ],
    edges: [{ from: "a.ts", to: "slo.1", relation: "affects_slo" as const }],
  };
  const m13 = analyzeCausalBlastRadius(graph, "a.ts");
  const sec = "root-secret-v19";
  const tok = attenuateCapabilityToken(
    mintCapabilityToken(sec, "orgA", "orgB", "t1", [{ kind: "repo", value: "r1" }]),
    { kind: "action", value: "patch" },
  );
  const m14 = verifyCapabilityToken(tok, sec, {
    repo: "r1",
    action: "patch",
    nowMs: 100,
    requestedBudgetCents: 10,
  });
  return [
    {
      id: "M13",
      wave: 3,
      name: "Causal World Model",
      passed: m13.affectedSlos.length === 1,
      detail: `risk=${m13.riskScore}`,
    },
    {
      id: "M14",
      wave: 3,
      name: "Federated Macaroon Mesh",
      passed: m14.authorized,
      detail: `caveats=${m14.caveatsChecked}`,
    },
  ];
}

export function runWave3Checks(): MoonshotCheckResult[] {
  const m11 = synthesizeAndLockSpec({
    issueNumber: 1,
    title: "Add API route",
    body: "Add route",
    resolvedAnswers: { "amb-auth": "Bearer token" },
  });
  const [m13, m14] = checkM13AndM14();
  const m15 = compileMigrationPlan(
    [
      {
        moduleId: "m1",
        estimatedLoc: 150,
        dependsOn: [],
        exportedSymbolsBefore: ["f"],
        exportedSymbolsAfter: ["f"],
      },
    ],
    300,
  );
  return [
    {
      id: "M11",
      wave: 3,
      name: "Spec-First BOED Synthesis",
      passed: m11.readyToCode,
      detail: `lock=${m11.specLockDigest.slice(0, 10)}`,
    },
    checkM12(),
    m13,
    m14,
    {
      id: "M15",
      wave: 3,
      name: "Migration Compiler",
      passed: m15.safe,
      detail: `waves=${m15.prWaves.length}`,
    },
  ];
}

async function checkM16(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const m16 = verifyHwOrContractArtifact({
    filePath: "Vault.sol",
    language: "solidity",
    source: "function w(uint a) external { balances[msg.sender] -= a; }",
  });
  const ok = m16.passed && (await provesUnsat(ws, m16.invariantSmt2));
  return {
    id: "M16",
    wave: 4,
    name: "HW & Smart-Contract Pack",
    passed: ok,
    detail: `z3Unsat=${ok}`,
  };
}

async function checkM17(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const tx = {
    txId: "t1",
    idempotencyKey: "k1",
    preparerId: "a",
    approverId: "b",
    legs: [
      { account: "cash", side: "debit" as const, amountCents: 100 },
      { account: "rev", side: "credit" as const, amountCents: 100 },
    ],
  };
  const m17 = verifyFinancialLedgerBatch([tx], {
    dualControlThresholdCents: 50,
    requireIntegerCents: true,
  });
  const ok = m17.passed && (await provesUnsat(ws, m17.conservationSmt2));
  return { id: "M17", wave: 4, name: "Financial Ledger Pack", passed: ok, detail: `z3Unsat=${ok}` };
}

function checkM18(): MoonshotCheckResult {
  const m18 = verifyAiAppRollout(
    {
      releaseId: "r1",
      datasets: [
        { datasetId: "d1", sensitivity: "public", redacted: true, targetSink: "external-llm" },
      ],
      redTeamProbes: [{ probeId: "p1", category: "jailbreak", resisted: true }],
      baselineEvalScore: 0.9,
      candidateEvalScore: 0.91,
      candidateCostPer1kUsd: 0.5,
      candidateP95LatencyMs: 500,
    },
    {
      minRedTeamResistanceRate: 0.95,
      maxEvalRegression: 0.01,
      maxCostPer1kUsd: 1.0,
      maxP95LatencyMs: 1000,
    },
  );
  return {
    id: "M18",
    wave: 4,
    name: "AI/LLM App Pack",
    passed: m18.passed,
    detail: `resistance=${m18.redTeamResistanceRate}`,
  };
}

function checkM19(digest: string): MoonshotCheckResult {
  const m19 = verifySovereignM4Config(
    {
      deploymentMode: "M4-sovereign",
      inferenceEndpoint: "http://127.0.0.1:8000/v1",
      configuredEgressUrls: [],
      offlineMirrors: [{ artifact: "bun", expectedSha256: digest, observedSha256: digest }],
      hsmKeyId: "hsm-1",
      networkEgressDisabled: true,
    },
    [digest],
    "2026-12-26T16:00:00Z",
  );
  const ok = m19.compliant && Boolean(m19.bundle && verifySneakernetBundle(m19.bundle));
  return {
    id: "M19",
    wave: 4,
    name: "M4 Sovereign Mode",
    passed: ok,
    detail: `compliant=${m19.compliant}`,
  };
}

function checkM20(digest: string): MoonshotCheckResult {
  const snap = buildTrustFeedSnapshot({
    org: "sethdford",
    repo: "shipwright",
    version: "19.0.0",
    generatedAtIso: "2026-12-26T16:00:00Z",
    c2spCheckpointRoot: sha256Hex("c2sp"),
    witnessQuorumMet: true,
    starkTraceRoot: sha256Hex("stark"),
    doraGrade: "Elite",
    defectEscapeRatePct: 0.2,
    controls: [{ framework: "SOC2", controlId: "CC6.1", status: "pass", evidenceDigest: digest }],
  });
  const ok = snap.postureVerified && verifyTrustFeedSnapshot(snap).verified;
  return {
    id: "M20",
    wave: 4,
    name: "Live Trust Feed",
    passed: ok,
    detail: `controls=${snap.controlsPassed}/${snap.controlsTotal}`,
  };
}

export async function runWave4Checks(ws: WorkspaceStore): Promise<MoonshotCheckResult[]> {
  const d = sha256Hex("offline-bin");
  return [await checkM16(ws), await checkM17(ws), checkM18(), checkM19(d), checkM20(d)];
}
