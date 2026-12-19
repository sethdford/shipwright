import { describe, expect, test } from "bun:test";
import {
  buildTranscriptMerkleTree,
  planSpeculativeTrain,
  proveTranscriptInclusion,
  type TranscriptLeaf,
  verifyTranscriptInclusion,
} from "./merge-train";

describe("speculative merge train & Merkle transcript provenance (Wave E5)", () => {
  test("batches non-overlapping PRs into parallel waves and serializes conflicting PRs", () => {
    const plan = planSpeculativeTrain([
      {
        prNumber: 101,
        branch: "feat/a",
        title: "Add prove",
        riskTier: 0,
        touchedFiles: ["src/contexts/quality/domain/prove.ts"],
        checksPassed: true,
        proofVerified: true,
      },
      {
        prNumber: 102,
        branch: "feat/b",
        title: "Add sre",
        riskTier: 0,
        touchedFiles: ["src/contexts/orchestration/domain/sre.ts"],
        checksPassed: true,
        proofVerified: true,
      },
      {
        prNumber: 103,
        branch: "feat/c",
        title: "Touch prove too",
        riskTier: 1,
        touchedFiles: ["src/contexts/quality/domain/prove.ts"],
        checksPassed: true,
        proofVerified: true,
      },
      {
        prNumber: 104,
        branch: "feat/d",
        title: "Unverified PR",
        riskTier: 0,
        touchedFiles: ["README.md"],
        checksPassed: true,
        proofVerified: false,
      },
    ]);
    expect(plan.blocked).toEqual([{ prNumber: 104, reason: "ProofReceipt not verified" }]);
    expect(plan.conflicts.some((c) => c.kind === "file_overlap")).toBe(true);
    expect(plan.waves).toHaveLength(2);
    expect(plan.waves[0]?.prs).toEqual([102, 103]);
  });

  test("builds Merkle tree over agent transcript and verifies inclusion / rejects tampering", () => {
    const leaves: TranscriptLeaf[] = [
      {
        seq: 1,
        actor: "builder",
        modelFamily: "anthropic",
        tool: "read_file",
        target: "src/a.ts",
        digest: "aaa",
        timestamp: "2026-12-19T00:00:01Z",
      },
      {
        seq: 2,
        actor: "builder",
        modelFamily: "anthropic",
        tool: "edit_file",
        target: "src/a.ts",
        digest: "bbb",
        timestamp: "2026-12-19T00:00:02Z",
      },
      {
        seq: 3,
        actor: "reviewer",
        modelFamily: "openai",
        tool: "z3_prove",
        target: "durability-fencing",
        digest: "ccc",
        timestamp: "2026-12-19T00:00:03Z",
      },
    ];
    const tree = buildTranscriptMerkleTree(leaves);
    expect(tree.root).toHaveLength(64);
    expect(tree.modelFamilies).toEqual(["anthropic", "openai"]);

    const proof = proveTranscriptInclusion(leaves, 2);
    expect(proof).not.toBeNull();
    expect(proof && verifyTranscriptInclusion(proof)).toBe(true);
    expect(proof && verifyTranscriptInclusion({ ...proof, leafHash: "tampered" })).toBe(false);
  });
});
