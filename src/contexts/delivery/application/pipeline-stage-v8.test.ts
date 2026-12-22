import { describe, expect, test } from "bun:test";
import { checkReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { memoryKeyring } from "../../../testing/memory-keyring";
import type { PccReport } from "../../quality";
import type { ProofReceipt } from "../domain/proof-receipt";
import { evaluatePipelineV8Assurance, writeV8PipelineArtifacts } from "./pipeline-stage-v8";

const SAMPLE_RECEIPT: ProofReceipt = {
  schema: 1,
  runId: "run-v8-live",
  issueNumber: "9040",
  branch: "feat/demo",
  baseBranch: "main",
  commitSha: "abcdef1234567890abcdef1234567890abcdef12",
  generatedAt: "2026-12-20T00:00:00.000Z",
  sizing: { tier: "M", topology: "parallel", roles: ["builder"], attempts: 1 },
  verification: {
    testCommand: "bun test",
    testsPassed: true,
    diffAuditPassed: true,
    diffBlocking: [],
    reviewApproved: true,
    appProofStatus: "pass",
  },
  digests: {
    patchSha256: "a".repeat(64),
    testOutputSha256: "b".repeat(64),
    receiptSha256: "c".repeat(64),
  },
  dora: { selfHealCycles: 0, costUsd: 0.42 },
};

const CLEAN_PCC: PccReport = {
  schema: 1,
  verdict: "ALLOW_ZERO_HUMAN_MERGE",
  allowZeroHumanMerge: true,
  commitSha: SAMPLE_RECEIPT.commitSha,
  passedCount: 8,
  totalGates: 8,
  failedGates: [],
  gates: [{ id: "G1_FORMAL_SPEC", passed: true, detail: "ok" }],
  bundleDigest: "d".repeat(64),
};

describe("Live Pipeline v8.0 Assurance Integration", () => {
  test("evaluates PASAC, selective verifier, SGVR milestones, and seals the proof receipt", async () => {
    const written = new Map<string, string>();
    const logs: string[] = [];
    const keys = memoryKeyring("a");
    const res = await writeV8PipelineArtifacts(
      "/art",
      {
        runId: SAMPLE_RECEIPT.runId,
        commitSha: SAMPLE_RECEIPT.commitSha,
        goal: "REQ-001: Must enforce rate limit <= 100 req/min and return HTTP 429 error on breach for authenticated users.",
        planMd:
          "# Plan\n- [ ] Compile Z3 spec invariants\n- [ ] Add TypeScript schema\n- [ ] Run unit tests\n",
        diff: "+++ b/src/contexts/delivery/domain/rate.ts\n+export const LIMIT = 100;\n",
        receipt: SAMPLE_RECEIPT,
        pccReport: CLEAN_PCC,
      },
      async (p, c) => {
        written.set(p, c);
      },
      (m) => logs.push(m),
      keys,
    );

    expect(res.pasac.verdict).toBe("ALLOW");
    expect(res.milestones.length).toBe(3);
    expect(res.clarity.verdict).toBe("PROCEED");
    expect(written.has("/art/v8-assurance.json")).toBe(true);
    expect(written.has("/art/receipt-seal.json")).toBe(true);
    expect(logs[0]).toContain("Receipt=sealed by");

    const sealed = JSON.parse(written.get("/art/receipt-seal.json") ?? "");
    const { receiptSha256, seal } = sealed;
    expect(receiptSha256).toBe(SAMPLE_RECEIPT.digests?.receiptSha256);
    const good = await checkReceiptSeal(keys, "pipeline-receipt", receiptSha256, seal);
    expect(good.trusted).toBe(true);
    const stranger = await checkReceiptSeal(
      memoryKeyring("b"),
      "pipeline-receipt",
      receiptSha256,
      seal,
    );
    expect(stranger.trusted).toBe(false);
  });

  test("mines Socratic behavioral rules automatically when PCC gates fail", () => {
    const failedPcc: PccReport = {
      schema: 1,
      verdict: "REJECT_PROOF_FAILED",
      allowZeroHumanMerge: false,
      commitSha: SAMPLE_RECEIPT.commitSha,
      passedCount: 6,
      totalGates: 8,
      failedGates: ["G3_SATISFIX_100"],
      gates: [{ id: "G3_SATISFIX_100", passed: false, detail: "Missing proof for REQ-002" }],
      bundleDigest: "e".repeat(64),
    };
    const res = evaluatePipelineV8Assurance({
      runId: "run-v8-fail",
      commitSha: SAMPLE_RECEIPT.commitSha,
      goal: "Fix auth",
      planMd: "",
      diff: "+++ b/src/auth.ts\n+return true;\n",
      receipt: SAMPLE_RECEIPT,
      pccReport: failedPcc,
    });
    expect(res.socratic.uniqueRules).toBe(1);
    expect(res.socraticRulesMarkdown).toContain("SOC-001");
    expect(res.socraticRulesMarkdown).toContain("assertPccGatePasses");
  });
});
