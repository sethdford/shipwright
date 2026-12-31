import { describe, expect, test } from "bun:test";
import {
  canonicalJson,
  decodePayloadBase64,
  encodePayloadBase64,
  evaluateTrustTier,
  parseTrustArgs,
  renderTrustHelp,
} from "./proof-attestation";
import type { ProofReceipt } from "./proof-receipt";

const GREEN_RECEIPT: ProofReceipt = {
  schema: 1,
  runId: "run-1",
  issueNumber: "42",
  branch: "feat/x",
  baseBranch: "main",
  commitSha: "abcdef1234567890",
  generatedAt: "2026-12-18T12:00:00Z",
  sizing: { tier: "S", topology: "solo", roles: ["builder"], attempts: 1 },
  verification: {
    testCommand: "bun test",
    testsPassed: true,
    diffAuditPassed: true,
    diffBlocking: [],
    reviewApproved: true,
    appProofStatus: "pass",
  },
  mutation: { scorePct: 92, killed: 11, survived: 1, total: 12, verdict: "pass" },
};

describe("proof-attestation & 3-tier trust policy", () => {
  test("grants Tier 0 auto-merge for small, clean, high-mutation-kill changes", () => {
    const res = evaluateTrustTier({
      filesChanged: [
        "src/contexts/quality/domain/foo.ts",
        "src/contexts/quality/domain/foo.test.ts",
      ],
      size: { files: 1, lines: 48 },
      receipt: GREEN_RECEIPT,
      signed: true,
    });
    expect(res.tier).toBe(0);
    expect(res.policy).toBe("auto_merge_eligible");
    expect(res.autoMergeAllowed).toBe(true);
    expect(res.requiredApprovals).toBe(0);
  });

  test("assigns Tier 1 when mutation score is below 80% or diff is medium", () => {
    const lowMut = evaluateTrustTier({
      filesChanged: ["src/a.ts"],
      size: { files: 1, lines: 30 },
      receipt: {
        ...GREEN_RECEIPT,
        mutation: { scorePct: 65, killed: 13, survived: 7, total: 20, verdict: "warn" },
      },
      signed: true,
    });
    expect(lowMut.tier).toBe(1);
    expect(lowMut.policy).toBe("spec_receipt_signoff");
    expect(lowMut.autoMergeAllowed).toBe(false);
  });

  test("a change on top of failing tests waits for a person, also when it only changes docs", () => {
    const { verification } = GREEN_RECEIPT;
    const receipt = { ...GREEN_RECEIPT, verification: { ...verification, oldFailures: ["old"] } };
    for (const filesChanged of [["src/a.ts"], ["docs/a.md"]]) {
      const res = evaluateTrustTier({
        filesChanged,
        size: { files: 1, lines: 5 },
        receipt,
        signed: true,
      });
      expect(res.autoMergeAllowed).toBe(false);
      expect(res.reasons.join()).toContain("1 test(s) that already failed on the base branch");
    }
  });

  test("a change to what Shipwright may do on its own always waits for a person (ADR-0055)", () => {
    const waits = [
      "scripts/sw-loop.sh",
      "scripts/lib/safety-gates.sh",
      "scripts/ci/state-sync.sh",
      ".github/actions/safety-gates/action.yml",
      "src/shared/kernel/verified-core.ts",
      "lean/ShipwrightKernel/CoreTheorems.lean",
      "src/contexts/delivery/application/pipeline-stage-merge.ts",
      "src/contexts/delivery/application/pipeline-stage-steward.ts",
      "src/contexts/delivery/domain/proof-attestation.ts",
      "src/contexts/delivery/domain/proof-receipt.ts",
      "src/contexts/orchestration/domain/intake.ts",
      "src/contexts/orchestration/domain/breaker.ts",
      "src/contexts/governance/domain/claim-gate-b1-b8.ts",
      "src/contexts/learning/application/retro-file.ts",
    ];
    for (const path of waits) {
      const v = evaluateTrustTier({
        filesChanged: [path],
        size: { files: 1, lines: 5 },
        receipt: GREEN_RECEIPT,
        signed: true,
      });
      expect({ path, tier: v.tier }).toEqual({ path, tier: 2 });
    }
    const plain = evaluateTrustTier({
      filesChanged: ["src/contexts/observability/domain/vitals.ts"],
      size: { files: 1, lines: 5 },
      receipt: GREEN_RECEIPT,
      signed: true,
    });
    expect(plain.highRiskPaths).toEqual([]);
  });

  test("escalates to Tier 2 on security/workflow paths or failed verification", () => {
    const wf = evaluateTrustTier({
      filesChanged: [".github/workflows/ci.yml"],
      size: { files: 1, lines: 5 },
      receipt: GREEN_RECEIPT,
      signed: true,
    });
    expect(wf.tier).toBe(2);
    expect(wf.policy).toBe("full_human_review");
    expect(wf.highRiskPaths).toEqual([".github/workflows/ci.yml"]);

    const redteamFail = evaluateTrustTier({
      filesChanged: ["src/a.ts"],
      size: { files: 1, lines: 10 },
      receipt: GREEN_RECEIPT,
      redteamPassed: false,
    });
    expect(redteamFail.tier).toBe(2);
  });

  test("canonicalizes and round-trips SLSA/in-toto statement payload deterministically", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    const trust = evaluateTrustTier({
      filesChanged: ["docs/readme.md"],
      size: { files: 1, lines: 4 },
      receipt: GREEN_RECEIPT,
      signed: true,
    });
    const payload = encodePayloadBase64({
      _type: "https://in-toto.io/Statement/v1",
      predicateType: "https://shipwright.dev/attestation/proof-receipt/v1",
      subject: [{ name: "commit:abcdef1234567890", digest: { sha256: "00".repeat(32) } }],
      predicate: { receipt: GREEN_RECEIPT, trust, attestedAt: "2026-12-18T12:00:00Z" },
    });
    const decoded = decodePayloadBase64(payload);
    expect(decoded?.predicate.receipt.issueNumber).toBe("42");
    expect(decodePayloadBase64("not-base64!!!")).toBeNull();
  });

  test("parses trust CLI arguments", () => {
    expect(parseTrustArgs(["evaluate", "--base", "origin/main", "--json"])).toEqual({
      kind: "evaluate",
      baseRef: "origin/main",
      receiptPath: undefined,
      json: true,
    });
    expect(parseTrustArgs(["sign", "r.json", "--out", "att.json"])).toEqual({
      kind: "sign",
      receiptPath: "r.json",
      outPath: "att.json",
      keyId: "shipwright-local",
    });
    expect(parseTrustArgs(["verify", "att.json", "--json"])).toEqual({
      kind: "verify",
      envelopePath: "att.json",
      json: true,
    });
    expect(renderTrustHelp()).toContain("Tier 0");
  });
});
