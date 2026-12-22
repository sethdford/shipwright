/**
 * Shipwright v18.0 Pillar 3 (ADR-0043): Pure F1 Hardware Enclave / TEE Quote Verifier
 * supporting AMD SEV-SNP, Intel TDX, AWS Nitro Enclaves, and TPM 2.0 PCR quotes
 * bound cryptographically to WOTS-SHA256-w16 receipts and RFC 6962 log entries.
 */
import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import {
  complianceSha256Hex,
  signDigestWots,
  verifyDigestWots,
  type WotsSignatureBundle,
} from "./compliance-wots";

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
  readonly wotsBinding: WotsSignatureBundle;
  readonly seal?: ReceiptSeal;
}

export interface EnclaveQuotePolicy {
  readonly allowedPlatforms: readonly EnclavePlatform[];
  readonly allowedMeasurements: readonly string[];
  readonly minTcbVersion: number;
  readonly expectedNonce?: string;
  readonly expectedReceiptDigest?: string;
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
  return complianceSha256Hex(
    `enclave-quote-v1|${q.platform}|${q.measurementSha256}|${q.tcbVersion}|${q.debugDisabled}|${q.nonce}|${q.boundReceiptDigest}`,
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
    wotsBinding: signDigestWots(quoteDigest, `enclave:${input.seed}`),
  };
}

function checkQuotePolicy(quote: HardwareAttestationQuote, policy: EnclaveQuotePolicy): string[] {
  const violations: string[] = [];
  if (!policy.allowedPlatforms.includes(quote.platform)) {
    violations.push(`Platform '${quote.platform}' is not allowlisted.`);
  }
  if (!SHA_RE.test(quote.measurementSha256)) {
    violations.push("Invalid enclave measurementSha256.");
  } else if (!policy.allowedMeasurements.includes(quote.measurementSha256)) {
    violations.push(
      `Enclave measurement '${quote.measurementSha256.slice(0, 12)}' not in allowlist.`,
    );
  }
  if (!quote.debugDisabled) {
    violations.push("Enclave debug mode MUST be disabled (debugDisabled !== true).");
  }
  if (quote.tcbVersion < policy.minTcbVersion) {
    violations.push(`TCB version ${quote.tcbVersion} below minimum floor ${policy.minTcbVersion}.`);
  }
  if (policy.expectedNonce && quote.nonce !== policy.expectedNonce) {
    violations.push("Freshness nonce mismatch (possible replay attack).");
  }
  if (policy.expectedReceiptDigest && quote.boundReceiptDigest !== policy.expectedReceiptDigest) {
    violations.push("Bound receipt digest mismatch.");
  }
  return violations;
}

/** Checks integrity and policy only; the caller must also check the seal (ADR-0044). */
export function verifyBoundEnclaveQuote(
  quote: HardwareAttestationQuote,
  policy: EnclaveQuotePolicy,
): EnclaveVerifyResult {
  if (quote?.schema !== "hardware-enclave-quote-v1") {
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
  violations.push(...verifyDigestWots(quote.wotsBinding, recomputed));
  return {
    verified: violations.length === 0,
    platform: quote.platform,
    measurementSha256: quote.measurementSha256,
    violations,
  };
}
