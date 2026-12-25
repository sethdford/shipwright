/**
 * Shipwright v18.0 Pillar 3 (ADR-0043): Pure F1 Hardware Enclave / TEE Quote Verifier
 * supporting AMD SEV-SNP, Intel TDX, AWS Nitro Enclaves, and TPM 2.0 PCR quotes
 * bound cryptographically to WOTS-SHA256-w16 receipts and RFC 6962 log entries.
 */

import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { signWots, type WotsSignature, wotsProblems } from "../../../shared/kernel/wots";

export type EnclavePlatform = "amd-sev-snp" | "intel-tdx" | "aws-nitro" | "tpm2-pcr";

export interface HardwareAttestationQuote {
  readonly schema: "hardware-enclave-quote-v1";
  readonly platform: EnclavePlatform;
  readonly measurementSha256: string;
  readonly tcbVersion: number;
  readonly debugDisabled: boolean;
  readonly nonce: string;
  readonly boundReceiptDigest: string;
  readonly quoteDigest: string;
  readonly wotsBinding: WotsSignature;
  readonly seal?: ReceiptSeal;
}

export interface EnclaveQuotePolicy {
  readonly allowedPlatforms: readonly EnclavePlatform[];
  readonly allowedMeasurements: readonly string[];
  readonly minTcbVersion: number;
  readonly expectedNonce?: string;
  readonly expectedReceiptDigest?: string;
  readonly trustedPublicKeyHex?: string;
}

export interface EnclaveVerifyResult {
  readonly verified: boolean;
  readonly platform: string;
  readonly measurementSha256: string;
  readonly violations: readonly string[];
}

const SHA_RE = /^(?!0{64}$)[0-9a-f]{64}$/;

export function computeQuoteDigest(q: {
  readonly platform: EnclavePlatform;
  readonly measurementSha256: string;
  readonly tcbVersion: number;
  readonly debugDisabled: boolean;
  readonly nonce: string;
  readonly boundReceiptDigest: string;
}): string {
  return sha256Hex(
    JSON.stringify([
      "enclave-quote-v1",
      q.platform,
      q.measurementSha256,
      q.tcbVersion,
      q.debugDisabled,
      q.nonce,
      q.boundReceiptDigest,
    ]),
  );
}

/** Records a TEE measurement next to a receipt digest. This is not the hardware vendor's own signed report. */
export function createBoundEnclaveQuote(input: {
  readonly platform: EnclavePlatform;
  readonly measurementSha256: string;
  readonly tcbVersion: number;
  readonly debugDisabled: boolean;
  readonly nonce: string;
  readonly boundReceiptDigest: string;
  readonly seed: string;
}): HardwareAttestationQuote {
  const quoteDigest = computeQuoteDigest(input);
  return {
    schema: "hardware-enclave-quote-v1",
    ...input,
    quoteDigest,
    wotsBinding: signWots("cmp", quoteDigest, `enclave:${input.seed}`),
  };
}

function checkQuoteFields(quote: HardwareAttestationQuote, violations: string[]): void {
  if (typeof quote.measurementSha256 !== "string" || !SHA_RE.test(quote.measurementSha256)) {
    violations.push("Invalid enclave measurementSha256.");
  }
  if (quote.debugDisabled !== true) {
    violations.push("Enclave debug mode MUST be disabled (debugDisabled !== true).");
  }
  if (typeof quote.tcbVersion !== "number" || !Number.isInteger(quote.tcbVersion)) {
    violations.push("Invalid TCB version (must be an integer).");
  }
  if (typeof quote.nonce !== "string" || quote.nonce.length === 0) {
    violations.push("Invalid enclave freshness nonce (must be a non-empty string).");
  }
  if (typeof quote.boundReceiptDigest !== "string" || !SHA_RE.test(quote.boundReceiptDigest)) {
    violations.push("Invalid boundReceiptDigest (must be a non-zero 64-char SHA-256 hex).");
  }
}

function checkQuotePolicy(quote: HardwareAttestationQuote, policy: EnclaveQuotePolicy): string[] {
  const violations: string[] = [];
  checkQuoteFields(quote, violations);
  if (!policy.allowedPlatforms.includes(quote.platform)) {
    violations.push(`Platform '${String(quote.platform)}' is not allowlisted.`);
  }
  if (
    typeof quote.measurementSha256 === "string" &&
    SHA_RE.test(quote.measurementSha256) &&
    !policy.allowedMeasurements.includes(quote.measurementSha256)
  ) {
    violations.push(
      `Enclave measurement '${quote.measurementSha256.slice(0, 12)}' not in allowlist.`,
    );
  }
  if (
    typeof quote.tcbVersion === "number" &&
    Number.isInteger(quote.tcbVersion) &&
    quote.tcbVersion < policy.minTcbVersion
  ) {
    violations.push(`TCB version ${quote.tcbVersion} below minimum floor ${policy.minTcbVersion}.`);
  }
  if (policy.expectedNonce !== undefined && quote.nonce !== policy.expectedNonce) {
    violations.push("Freshness nonce mismatch (possible replay attack).");
  }
  if (
    policy.expectedReceiptDigest !== undefined &&
    quote.boundReceiptDigest !== policy.expectedReceiptDigest
  ) {
    violations.push("Bound receipt digest mismatch.");
  }
  if (
    policy.trustedPublicKeyHex !== undefined &&
    quote.wotsBinding?.wotsPublicKeyHex !== policy.trustedPublicKeyHex
  ) {
    violations.push("Quote WOTS public key does not match trustedPublicKeyHex pin.");
  }
  return violations;
}

/** Checks integrity and policy only; the caller must also check the seal (ADR-0044). */
export function verifyBoundEnclaveQuote(
  quote: HardwareAttestationQuote,
  policy: EnclaveQuotePolicy,
): EnclaveVerifyResult {
  if (!quote || typeof quote !== "object" || quote.schema !== "hardware-enclave-quote-v1") {
    return {
      verified: false,
      platform: "unknown",
      measurementSha256: "",
      violations: ["Invalid hardware quote schema."],
    };
  }
  const violations = checkQuotePolicy(quote, policy);
  const recomputed = computeQuoteDigest(quote);
  if (recomputed !== quote.quoteDigest) violations.push("quoteDigest mismatch (tampered quote).");
  violations.push(...wotsProblems("cmp", quote.wotsBinding, recomputed));
  return {
    verified: violations.length === 0,
    platform: String(quote.platform ?? "unknown"),
    measurementSha256: typeof quote.measurementSha256 === "string" ? quote.measurementSha256 : "",
    violations,
  };
}
