import { describe, expect, test } from "bun:test";
import { complianceSha256Hex } from "./compliance-wots";
import {
  createBoundEnclaveQuote,
  type EnclaveQuotePolicy,
  verifyBoundEnclaveQuote,
} from "./enclave-quote";

describe("enclave-quote (v18.0 Pillar 3 — Hardware Attestation Quote Verifier)", () => {
  const measurement = complianceSha256Hex("shipwright-sev-snp-image-v18");
  const receipt = complianceSha256Hex("proof-receipt-v18");
  const policy: EnclaveQuotePolicy = {
    allowedPlatforms: ["amd-sev-snp", "intel-tdx", "aws-nitro", "tpm2-pcr"],
    allowedMeasurements: [measurement],
    minTcbVersion: 3,
    expectedNonce: "nonce-fresh-18",
    expectedReceiptDigest: receipt,
  };

  test("verifies production AMD SEV-SNP quote bound to WOTS receipt", () => {
    const q = createBoundEnclaveQuote({
      platform: "amd-sev-snp",
      measurementSha256: measurement,
      tcbVersion: 4,
      debugDisabled: true,
      nonce: "nonce-fresh-18",
      boundReceiptDigest: receipt,
      seed: "enclave-seed-1",
    });
    const res = verifyBoundEnclaveQuote(q, policy);
    expect(res.verified).toBe(true);
    expect(res.violations).toHaveLength(0);
  });

  test("rejects debug-enabled enclave or downgraded TCB version fail-closed", () => {
    const debugQ = createBoundEnclaveQuote({
      platform: "amd-sev-snp",
      measurementSha256: measurement,
      tcbVersion: 1,
      debugDisabled: false,
      nonce: "nonce-fresh-18",
      boundReceiptDigest: receipt,
      seed: "enclave-seed-2",
    });
    const res = verifyBoundEnclaveQuote(debugQ, policy);
    expect(res.verified).toBe(false);
    expect(res.violations.some((v) => v.includes("debug mode"))).toBe(true);
    expect(res.violations.some((v) => v.includes("TCB version"))).toBe(true);
  });

  test("hostile regressions: rejects truthy string debugDisabled, NaN tcbVersion, wrong pubkey pin, and delimiter injection", () => {
    const valid = createBoundEnclaveQuote({
      platform: "amd-sev-snp",
      measurementSha256: measurement,
      tcbVersion: 4,
      debugDisabled: true,
      nonce: "nonce-fresh-18",
      boundReceiptDigest: receipt,
      seed: "enclave-seed-3",
    });
    // Type confusion: debugDisabled: "false" and tcbVersion: NaN
    const coerced = {
      ...valid,
      debugDisabled: "false" as unknown as boolean,
      tcbVersion: Number.NaN,
    };
    const rCoerced = verifyBoundEnclaveQuote(coerced, policy);
    expect(rCoerced.verified).toBe(false);
    expect(rCoerced.violations.some((v) => v.includes("debug mode"))).toBe(true);
    expect(rCoerced.violations.some((v) => v.includes("TCB version"))).toBe(true);

    // Trusted public key pinning catches forged self-signed quotes
    const rPin = verifyBoundEnclaveQuote(valid, {
      ...policy,
      trustedPublicKeyHex: "a".repeat(64),
    });
    expect(rPin.verified).toBe(false);
    expect(rPin.violations.some((v) => v.includes("trustedPublicKeyHex"))).toBe(true);

    // Pipe delimiter injection in nonce cannot collide with different fields
    const pipeA = createBoundEnclaveQuote({
      platform: "amd-sev-snp",
      measurementSha256: measurement,
      tcbVersion: 4,
      debugDisabled: true,
      nonce: "a|b",
      boundReceiptDigest: receipt,
      seed: "enclave-seed-4",
    });
    expect(verifyBoundEnclaveQuote(pipeA, { ...policy, expectedNonce: "" }).verified).toBe(false);
  });
});
