/**
 * Moonshot 1 (ADR-0073): Silicon-Rooted Remote Attestation Verifier.
 *
 * Pure domain verifier for hardware enclave attestation chains (AMD SEV-SNP, Intel TDX,
 * AWS Nitro COSE-Sign1). Recomputes cert fingerprints from `publicKeyPem`, binds every
 * signed canonical payload to parsed cert/quote fields, enforces pinned vendor roots,
 * validity windows, CA constraints, TCB SVN floors, debug-disabled bits, and nonce+receipt
 * reportData binding.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export type SiliconVendor = "amd-sev-snp" | "intel-tdx" | "aws-nitro";

export interface AttestationCert {
  readonly subject: string;
  readonly issuer: string;
  readonly publicKeyPem: string;
  readonly fingerprintSha256: string;
  readonly notBeforeIso: string;
  readonly notAfterIso: string;
  readonly isCa: boolean;
  readonly signatureHex: string;
  readonly tbsCanonical: string;
}

export interface SiliconQuote {
  readonly schema: "silicon-quote-v1";
  readonly vendor: SiliconVendor;
  readonly measurementSha256: string;
  readonly tcbSvn: number;
  readonly debugEnabled: boolean;
  readonly reportDataSha256: string;
  readonly nonce: string;
  readonly receiptDigest: string;
  readonly quoteCanonical: string;
  readonly quoteSignatureHex: string;
  readonly certChain: readonly AttestationCert[];
}

export interface SiliconTrustPolicy {
  readonly vendor: SiliconVendor;
  readonly trustedRootFingerprints: readonly string[];
  readonly allowedMeasurements: readonly string[];
  readonly minTcbSvn: number;
  readonly requireDebugDisabled: boolean;
  readonly nowIso: string;
}

export type SignatureVerifier = (
  publicKeyPem: string,
  messageCanonical: string,
  signatureHex: string,
) => boolean;

export interface SiliconAttestationVerdict {
  readonly verified: boolean;
  readonly vendor: SiliconVendor;
  readonly chainLength: number;
  readonly rootFingerprint: string;
  readonly measurementSha256: string;
  readonly reportDataBound: boolean;
  readonly violations: readonly string[];
}

export function computeExpectedReportData(nonce: string, receiptDigest: string): string {
  return sha256Hex(JSON.stringify(["silicon-report-v1", nonce, receiptDigest]));
}

export function expectedCertTbsCanonical(
  cert: Omit<AttestationCert, "signatureHex" | "tbsCanonical">,
): string {
  return JSON.stringify([
    "silicon-cert-v1",
    cert.subject,
    cert.issuer,
    cert.publicKeyPem,
    cert.notBeforeIso,
    cert.notAfterIso,
    cert.isCa,
  ]);
}

export function expectedQuoteCanonical(
  q: Pick<
    SiliconQuote,
    "schema" | "vendor" | "measurementSha256" | "tcbSvn" | "debugEnabled" | "reportDataSha256"
  >,
): string {
  return JSON.stringify([
    q.schema,
    q.vendor,
    q.measurementSha256,
    q.tcbSvn,
    q.debugEnabled,
    q.reportDataSha256,
  ]);
}

function checkCertWindow(cert: AttestationCert, nowMs: number, label: string, out: string[]): void {
  const nb = Date.parse(cert.notBeforeIso);
  const na = Date.parse(cert.notAfterIso);
  if (!Number.isFinite(nb) || !Number.isFinite(na) || nb >= na) {
    out.push(`${label}: invalid validity window`);
    return;
  }
  if (nowMs < nb || nowMs > na) {
    out.push(`${label}: certificate expired or not yet valid`);
  }
}

function checkCertIntegrity(cert: AttestationCert, label: string, violations: string[]): string {
  const computedFp = sha256Hex(cert.publicKeyPem);
  if (cert.fingerprintSha256 !== computedFp) {
    violations.push(`${label}: fingerprintSha256 does not match sha256(publicKeyPem)`);
  }
  if (cert.tbsCanonical !== expectedCertTbsCanonical(cert)) {
    violations.push(`${label}: tbsCanonical does not match parsed certificate fields`);
  }
  return computedFp;
}

function verifyChildLink(
  child: AttestationCert,
  parent: AttestationCert,
  idx: number,
  nowMs: number,
  verifySig: SignatureVerifier,
  violations: string[],
): void {
  const label = idx === 0 ? "leaf" : `intermediate[${idx}]`;
  checkCertIntegrity(child, label, violations);
  if (idx > 0 && !child.isCa) violations.push(`${label}: intermediate missing isCa=true`);
  if (idx === 0 && child.isCa) violations.push("leaf: attestation leaf must not have isCa=true");
  if (child.issuer !== parent.subject) {
    violations.push(`${label}: issuer "${child.issuer}" != parent subject "${parent.subject}"`);
  }
  checkCertWindow(child, nowMs, label, violations);
  if (!verifySig(parent.publicKeyPem, child.tbsCanonical, child.signatureHex)) {
    violations.push(`${label}: signature verification against parent key failed`);
  }
}

function verifyCertChain(
  chain: readonly AttestationCert[],
  policy: SiliconTrustPolicy,
  verifySig: SignatureVerifier,
  nowMs: number,
  violations: string[],
): string {
  if (chain.length < 2) {
    violations.push("Certificate chain must contain at least leaf and root CA");
    return "";
  }
  const root = chain[chain.length - 1];
  if (!root) return "";
  const rootFp = checkCertIntegrity(root, "root", violations);
  if (root.subject !== root.issuer) violations.push("Root certificate is not self-issued");
  if (!root.isCa) violations.push("Root certificate missing isCa=true");
  if (!policy.trustedRootFingerprints.includes(rootFp))
    violations.push(`Untrusted root fingerprint: ${rootFp}`);
  if (!verifySig(root.publicKeyPem, root.tbsCanonical, root.signatureHex)) {
    violations.push("Root self-signature verification failed");
  }
  checkCertWindow(root, nowMs, "root", violations);
  for (let i = 0; i < chain.length - 1; i++) {
    const child = chain[i];
    const parent = chain[i + 1];
    if (child && parent) verifyChildLink(child, parent, i, nowMs, verifySig, violations);
  }
  return rootFp;
}

function checkQuoteFields(
  quote: SiliconQuote,
  policy: SiliconTrustPolicy,
  violations: string[],
): boolean {
  if (quote.schema !== "silicon-quote-v1") violations.push("Unsupported quote schema");
  if (quote.vendor !== policy.vendor) violations.push(`Vendor mismatch: ${quote.vendor}`);
  if (!Number.isInteger(quote.tcbSvn) || quote.tcbSvn < policy.minTcbSvn) {
    violations.push(`TCB SVN ${String(quote.tcbSvn)} below minimum ${policy.minTcbSvn}`);
  }
  if (policy.requireDebugDisabled && quote.debugEnabled) {
    violations.push("Enclave debug mode is enabled (forbidden by policy)");
  }
  if (!policy.allowedMeasurements.includes(quote.measurementSha256)) {
    violations.push(`Measurement ${quote.measurementSha256} not in allowlist`);
  }
  if (quote.quoteCanonical !== expectedQuoteCanonical(quote)) {
    violations.push("quoteCanonical does not match parsed quote fields");
  }
  const bound =
    quote.nonce.length >= 16 &&
    /^[0-9a-f]{64}$/.test(quote.receiptDigest) &&
    quote.reportDataSha256 === computeExpectedReportData(quote.nonce, quote.receiptDigest);
  if (!bound) violations.push("reportDataSha256 does not bind nonce and receiptDigest");
  return bound;
}

export function verifySiliconAttestation(
  quote: SiliconQuote,
  policy: SiliconTrustPolicy,
  verifySig: SignatureVerifier,
): SiliconAttestationVerdict {
  const violations: string[] = [];
  const reportDataBound = checkQuoteFields(quote, policy, violations);
  const nowMs = Date.parse(policy.nowIso);
  if (!Number.isFinite(nowMs)) violations.push("Invalid policy.nowIso timestamp");

  const rootFp = verifyCertChain(quote.certChain, policy, verifySig, nowMs, violations);
  const leaf = quote.certChain[0];
  if (!leaf || !verifySig(leaf.publicKeyPem, quote.quoteCanonical, quote.quoteSignatureHex)) {
    violations.push("Quote signature verification against leaf key failed");
  }
  return {
    verified: violations.length === 0,
    vendor: quote.vendor,
    chainLength: quote.certChain.length,
    rootFingerprint: rootFp,
    measurementSha256: quote.measurementSha256,
    reportDataBound,
    violations,
  };
}
