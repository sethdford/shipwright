import { describe, expect, test } from "bun:test";
import {
  generatePqWotsKeypair,
  sha256Hex,
  signHybridReceipt,
  verifyHybridReceipt,
} from "./pq-attestation";

describe("Hybrid Classical + Post-Quantum Hash-Based Attestation (hybrid_pq_v1)", () => {
  test("computes exact FIPS 180-4 SHA-256 test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("signs and verifies a 67-chain WOTS-SHA256-w16 + Ed25519 hybrid receipt", () => {
    const kp = generatePqWotsKeypair("shipwright-v8-pqc-seed-001");
    const digest = sha256Hex("pcc-receipt:run-9040:verdict=ALLOW_ZERO_HUMAN_MERGE");
    const envelope = signHybridReceipt(digest, kp, {
      publicKeyHex: "a".repeat(64),
      signatureHex: "b".repeat(128),
    });
    const ok = verifyHybridReceipt(digest, envelope);
    expect(ok.valid).toBe(true);
    expect(ok.pqVerified).toBe(true);
    expect(ok.chainsChecked).toBe(67);
  });

  test("fails closed on single-bit digest tampering or forged WOTS signature chain", () => {
    const kp = generatePqWotsKeypair("shipwright-v8-pqc-seed-002");
    const digest = sha256Hex("pcc-receipt:run-9041");
    const envelope = signHybridReceipt(digest, kp, {
      publicKeyHex: "c".repeat(64),
      signatureHex: "d".repeat(128),
    });

    const flippedDigest = (digest[0] === "0" ? "1" : "0") + digest.slice(1);
    expect(verifyHybridReceipt(flippedDigest, envelope).valid).toBe(false);

    const forgedChains = [...envelope.pq.signatureChains];
    forgedChains[0] = "0".repeat(64);
    const forgedEnvelope = { ...envelope, pq: { ...envelope.pq, signatureChains: forgedChains } };
    expect(verifyHybridReceipt(digest, forgedEnvelope).valid).toBe(false);
  });
});
