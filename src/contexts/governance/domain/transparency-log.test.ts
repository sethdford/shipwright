import { describe, expect, test } from "bun:test";
import {
  computeRfc6962Root,
  generateRfc6962ConsistencyProof,
  generateRfc6962InclusionProof,
  verifyRfc6962ConsistencyProof,
  verifyRfc6962InclusionProof,
} from "./transparency-log";

describe("transparency-log (v18.0 Pillar 3 — RFC 6962 Inclusion & Consistency Proofs)", () => {
  const entries = [
    "receipt-1:ops-remediation",
    "receipt-2:data-ifc",
    "receipt-3:iac-policy",
    "receipt-4:supply-chain",
    "receipt-5:migration",
    "receipt-6:comply",
    "receipt-7:autopilot",
  ];

  test("verifies RFC 6962 inclusion proofs for every leaf and rejects tampered leaf", () => {
    for (let i = 0; i < entries.length; i++) {
      const p = generateRfc6962InclusionProof(entries, i);
      expect(verifyRfc6962InclusionProof(p)).toBe(true);
    }
    const p3 = generateRfc6962InclusionProof(entries, 3);
    expect(verifyRfc6962InclusionProof({ ...p3, leafHash: "0".repeat(64) })).toBe(false);
  });

  test("verifies RFC 6962 consistency proofs for all (m, n) pairs and catches history rewrite", () => {
    for (let m = 1; m <= entries.length; m++) {
      const cp = generateRfc6962ConsistencyProof(entries, m);
      expect(verifyRfc6962ConsistencyProof(cp)).toBe(true);
    }
    // Simulate split-view / rewritten entry 0
    const rewritten = ["FORGED-ENTRY-0", ...entries.slice(1)];
    const badCp = {
      ...generateRfc6962ConsistencyProof(rewritten, 3),
      oldRoot: computeRfc6962Root(entries.slice(0, 3)),
    };
    expect(verifyRfc6962ConsistencyProof(badCp)).toBe(false);
  });
});
