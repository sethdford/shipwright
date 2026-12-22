/**
 * Shipwright v16.0 Pack 4 (ADR-0041): Pure F1 Zero-Trust Supply-Chain & Binary Release
 * Attestation Verifier with 67-chain WOTS-SHA256-w16 Post-Quantum Signatures.
 *
 * Audits CycloneDX-style SBOM + lockfile SHA-256 digests, enforces zero reachable
 * HIGH/CRITICAL CVEs, and cryptographically binds SBOM + lockfile + live Rust ELF64
 * binary hardening (`binary-verifier-rs`) + hermetic seccomp-bpf build isolation
 * (`sandbox-rs`) into an offline-verifiable post-quantum release receipt.
 */
import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { machineSha256Hex } from "./machine-receipt";

export interface SbomPackage {
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
  readonly license: string;
}

export interface AdvisoryEntry {
  readonly id: string;
  readonly packageName: string;
  readonly severity: "LOW" | "MODERATE" | "HIGH" | "CRITICAL";
  readonly reachable: boolean;
}

export interface SbomAuditResult {
  readonly safe: boolean;
  readonly packageCount: number;
  readonly sbomSha256: string;
  readonly reachableCriticalOrHighCves: number;
  readonly violations: readonly string[];
}

export interface SupplyChainReleaseClaims {
  readonly releaseTag: string;
  readonly sbomSha256: string;
  readonly lockfileSha256: string;
  readonly packageCount: number;
  /** `null`: no advisory list was given, so nothing is claimed about CVEs. */
  readonly reachableCriticalOrHighCves: number | null;
  readonly elfBinarySha256: string;
  readonly elfMerkleRoot: string;
  readonly elfHardened: boolean;
  readonly hermeticSandboxProved: boolean;
}

export interface SignedSupplyChainReceipt {
  readonly schema: "supply-chain-receipt-v1";
  readonly algorithm: "WOTS-SHA256-w16";
  readonly issuedAt: string;
  readonly claims: SupplyChainReleaseClaims;
  readonly canonicalDigest: string;
  readonly wotsPublicKeyHex: string;
  readonly wotsPublicKeyChains: readonly string[];
  readonly wotsSignatureChains: readonly string[];
  readonly seal?: ReceiptSeal;
}

export interface SupplyChainVerifyResult {
  readonly verified: boolean;
  readonly canonicalDigest: string;
  readonly violations: readonly string[];
  readonly reason: string;
}

const NONZERO_SHA = /^(?!0{64}$)[0-9a-f]{64}$/;
const FLOATING_VER = /^(\*|latest|next|canary|>=|>|\^0\.0\.0)/i;

function wotsChain(start: string, steps: number, idx: number): string {
  let cur = start;
  for (let s = 0; s < steps; s++) cur = machineSha256Hex(`sc-wots:${idx}:${cur}`);
  return cur;
}

function digestDigits(digestHex: string): readonly number[] {
  const digits: number[] = [];
  let csum = 0;
  for (let i = 0; i < 64; i++) {
    const nib = Number.parseInt(digestHex[i] ?? "0", 16);
    digits.push(nib);
    csum += 15 - nib;
  }
  return [...digits, (csum >>> 8) & 0xf, (csum >>> 4) & 0xf, csum & 0xf];
}

function checkSbomPackages(
  sorted: readonly SbomPackage[],
  lockfileDigests: Readonly<Record<string, string>>,
  violations: string[],
): void {
  if (sorted.length === 0) violations.push("SBOM package inventory cannot be empty.");
  for (const pkg of sorted) {
    if (!pkg.name.trim() || FLOATING_VER.test(pkg.version.trim())) {
      violations.push(`Package '${pkg.name}' uses floating or empty version '${pkg.version}'.`);
    }
    if (!NONZERO_SHA.test(pkg.sha256)) {
      violations.push(`Package '${pkg.name}@${pkg.version}' has invalid SHA-256 digest.`);
    }
    const pinned = lockfileDigests[`${pkg.name}@${pkg.version}`];
    if (!pinned || pinned !== pkg.sha256) {
      violations.push(
        `Package '${pkg.name}@${pkg.version}' digest missing or mismatched in lockfile.`,
      );
    }
  }
}

/** Audits SBOM packages against pinned lockfile SHA-256 digests and reachable CVEs. */
export function auditSbomAndLockfile(
  packages: readonly SbomPackage[],
  lockfileDigests: Readonly<Record<string, string>>,
  advisories: readonly AdvisoryEntry[],
): SbomAuditResult {
  const violations: string[] = [];
  const sorted = [...packages].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
  );
  checkSbomPackages(sorted, lockfileDigests, violations);
  let reachableHigh = 0;
  for (const adv of advisories) {
    if (adv.reachable && (adv.severity === "HIGH" || adv.severity === "CRITICAL")) {
      reachableHigh += 1;
      violations.push(`Reachable ${adv.severity} advisory ${adv.id} affects ${adv.packageName}.`);
    }
  }
  const canonicalSbom = sorted
    .map((p) => `${p.name}@${p.version}:${p.sha256}:${p.license}`)
    .join("\n");
  return {
    safe: violations.length === 0,
    packageCount: sorted.length,
    sbomSha256: machineSha256Hex(`cyclonedx-sbom-v1\n${canonicalSbom}`),
    reachableCriticalOrHighCves: reachableHigh,
    violations,
  };
}

/** Deterministic SHA-256 digest over supply-chain release claims. */
export function computeSupplyChainClaimsDigest(c: SupplyChainReleaseClaims): string {
  return machineSha256Hex(
    [
      "supply-chain-receipt-v1",
      c.releaseTag,
      c.sbomSha256,
      c.lockfileSha256,
      String(c.packageCount),
      String(c.reachableCriticalOrHighCves),
      c.elfBinarySha256,
      c.elfMerkleRoot,
      String(c.elfHardened),
      String(c.hermeticSandboxProved),
    ].join("|"),
  );
}

/** Fail-closed validation of release attestation claims. */
export function validateSupplyChainClaims(c: SupplyChainReleaseClaims): readonly string[] {
  if (!c || typeof c !== "object") return ["Missing supply-chain release claims."];
  const errs: string[] = [];
  if (!c.releaseTag?.trim()) errs.push("releaseTag must be non-empty.");
  if (!NONZERO_SHA.test(c.sbomSha256)) errs.push("Invalid sbomSha256.");
  if (!NONZERO_SHA.test(c.lockfileSha256)) errs.push("Invalid lockfileSha256.");
  if (c.packageCount < 1) errs.push("packageCount must be >= 1.");
  if (c.reachableCriticalOrHighCves !== 0 && c.reachableCriticalOrHighCves !== null)
    errs.push("Reachable HIGH/CRITICAL CVEs must be 0.");
  if (!NONZERO_SHA.test(c.elfBinarySha256)) errs.push("Invalid elfBinarySha256.");
  if (!NONZERO_SHA.test(c.elfMerkleRoot)) errs.push("Invalid elfMerkleRoot.");
  if (c.elfHardened !== true) errs.push("ELF64 binary hardening (PIE/RELRO/NX/W^X) not proved.");
  if (c.hermeticSandboxProved !== true)
    errs.push("Hermetic seccomp-bpf build isolation not proved.");
  return errs;
}

/** Signs supply-chain release claims with 67-chain WOTS-SHA256-w16 post-quantum attestation. */
export function signSupplyChainReceipt(
  claims: SupplyChainReleaseClaims,
  seed: string,
  issuedAt = new Date().toISOString(),
): SignedSupplyChainReceipt {
  const canonicalDigest = computeSupplyChainClaimsDigest(claims);
  const digits = digestDigits(canonicalDigest);
  const pubChains: string[] = [];
  const sigChains: string[] = [];
  for (let i = 0; i < 67; i++) {
    const sk = machineSha256Hex(`sc-sk:${seed}:${i}`);
    pubChains.push(wotsChain(sk, 15, i));
    sigChains.push(wotsChain(sk, digits[i] ?? 0, i));
  }
  return {
    schema: "supply-chain-receipt-v1",
    algorithm: "WOTS-SHA256-w16",
    issuedAt,
    claims,
    canonicalDigest,
    wotsPublicKeyHex: machineSha256Hex(pubChains.join(":")),
    wotsPublicKeyChains: pubChains,
    wotsSignatureChains: sigChains,
  };
}

function verifySupplyWots(receipt: SignedSupplyChainReceipt, digest: string): readonly string[] {
  const pub = receipt.wotsPublicKeyChains;
  const sig = receipt.wotsSignatureChains;
  if (!Array.isArray(pub) || !Array.isArray(sig) || pub.length !== 67 || sig.length !== 67) {
    return ["WOTS-SHA256-w16 requires 67 public and signature chains."];
  }
  const errs: string[] = [];
  if (machineSha256Hex(pub.join(":")) !== receipt.wotsPublicKeyHex) {
    errs.push("wotsPublicKeyHex mismatch.");
  }
  const digits = digestDigits(digest);
  for (let i = 0; i < 67; i++) {
    if (wotsChain(sig[i] ?? "", 15 - (digits[i] ?? 0), i) !== pub[i]) {
      errs.push(`WOTS-SHA256-w16 chain #${i} verification failed.`);
      break;
    }
  }
  return errs;
}

/** Integrity only; the caller must also check the seal (ADR-0044). */
export function verifySupplyChainReceipt(
  receipt: SignedSupplyChainReceipt,
): SupplyChainVerifyResult {
  if (!receipt || typeof receipt !== "object") {
    return {
      verified: false,
      canonicalDigest: "",
      violations: ["Not an object."],
      reason: "Invalid receipt.",
    };
  }
  const violations: string[] = [];
  if (receipt.schema !== "supply-chain-receipt-v1" || receipt.algorithm !== "WOTS-SHA256-w16") {
    violations.push("Invalid schema or signature algorithm.");
  }
  violations.push(...validateSupplyChainClaims(receipt.claims));
  const recomputed = receipt.claims ? computeSupplyChainClaimsDigest(receipt.claims) : "";
  if (!recomputed || receipt.canonicalDigest !== recomputed) {
    violations.push("canonicalDigest mismatch (tampered supply-chain claims).");
  }
  violations.push(...verifySupplyWots(receipt, recomputed));
  const verified = violations.length === 0;
  return {
    verified,
    canonicalDigest: recomputed,
    violations,
    reason: verified
      ? `Supply-chain receipt is intact (${recomputed.slice(0, 12)}).`
      : (violations[0] ?? "Supply-chain verification failed."),
  };
}
