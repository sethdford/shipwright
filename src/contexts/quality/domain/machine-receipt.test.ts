import { describe, expect, test } from "bun:test";
import { sha256Hex } from "../../../shared/kernel/sha256";
import {
  type MachineAttestationClaims,
  signMachineProofReceipt,
  verifyMachineProofReceipt,
} from "./machine-receipt";

describe("machine-receipt (v15.0 Pillar 3 — WOTS-SHA256-w16 Dual-Kernel ProofReceipts)", () => {
  const validClaims: MachineAttestationClaims = {
    commitSha: "b0269ff4",
    leanTheoremsAudited: 25,
    lean4CicExportSha256: "a".repeat(64),
    lean4CicTheoremsRechecked: 8,
    tcbBinarySha256: "b".repeat(64),
    tcbElfMerkleRoot: "c".repeat(64),
    seccompBpfInstructions: 46,
    seccompBpfProvedUnsat: true,
    rlimitsEnforced: true,
    bitBlastLratSteps: 28,
  };

  test("matches FIPS 180-4 SHA-256 KAT, signs 67-chain WOTS receipt, and verifies cleanly", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const receipt = signMachineProofReceipt(validClaims, "test-seed-v15");
    expect(receipt.wotsPublicKeyChains.length).toBe(67);
    expect(receipt.wotsSignatureChains.length).toBe(67);
    const check = verifyMachineProofReceipt(receipt);
    expect(check.verified).toBe(true);
    expect(check.violations).toEqual([]);
  });

  test("fails closed on tampered claim, tampered WOTS chain, or all-zero binary hash", () => {
    const receipt = signMachineProofReceipt(validClaims, "test-seed-v15");
    const tamperedClaims = {
      ...receipt,
      claims: { ...receipt.claims, leanTheoremsAudited: 99 },
    };
    expect(verifyMachineProofReceipt(tamperedClaims).verified).toBe(false);

    const tamperedSig = {
      ...receipt,
      wotsSignatureChains: receipt.wotsSignatureChains.map((c, i) =>
        i === 0 ? "f".repeat(64) : c,
      ),
    };
    expect(verifyMachineProofReceipt(tamperedSig).verified).toBe(false);

    const zeroHashReceipt = signMachineProofReceipt(
      { ...validClaims, tcbBinarySha256: "0".repeat(64) },
      "test-seed-v15",
    );
    expect(verifyMachineProofReceipt(zeroHashReceipt).verified).toBe(false);
  });
});
