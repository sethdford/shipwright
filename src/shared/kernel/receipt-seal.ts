/**
 * Trusted seal for every receipt Shipwright writes (ADR-0044).
 *
 * A receipt is self-describing: anyone can recompute its digest and its one-time WOTS chains, so
 * those prove only that the file is intact. The seal says who made it. It is signed with Ed25519,
 * and also with ML-DSA-65 (FIPS 204, post-quantum) where the runtime has it, by a key the verifier
 * already trusts. A key that arrives inside the receipt is never trusted.
 */

export type ReceiptKind =
  | "machine-proof"
  | "supply-chain"
  | "compliance"
  | "disclosure"
  | "a2a-handoff"
  | "enclave-quote"
  | "autopilot"
  | "pipeline-receipt";

export interface ReceiptSeal {
  readonly schema: "receipt-seal-v1";
  /**
   * SHA-256 over the signer's public key or keys. It names a trusted key and never supplies one. A signer
   * with an ML-DSA key has a different id than its Ed25519 key alone, so that signature can't be left out.
   */
  readonly keyId: string;
  readonly ed25519Base64: string;
  readonly mlDsa65Base64?: string;
}

export interface SealCheck {
  readonly trusted: boolean;
  readonly keyId?: string;
  /** True when a post-quantum signature was required and checked. */
  readonly postQuantum?: boolean;
  readonly reason: string;
}

/** Signs with this machine's receipt key and checks seals against this machine's trusted keys. */
export interface ReceiptKeyring {
  seal(kind: ReceiptKind, digestHex: string): Promise<ReceiptSeal>;
  check(kind: ReceiptKind, digestHex: string, seal: unknown): Promise<SealCheck>;
  /** Unpredictable hex for salts and one-time keys. */
  randomHex(bytes: number): string;
}

const HEX_64 = /^[0-9a-f]{64}$/;

/** The exact bytes that get signed. The kind is included so a seal cannot move between receipt types. */
export function sealMessage(kind: ReceiptKind, digestHex: string): string {
  return `shipwright-receipt-seal-v1|${kind}|${digestHex}`;
}

export function parseSeal(raw: unknown): ReceiptSeal | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<ReceiptSeal>;
  if (s.schema !== "receipt-seal-v1") return null;
  if (typeof s.keyId !== "string" || !HEX_64.test(s.keyId)) return null;
  if (typeof s.ed25519Base64 !== "string" || !s.ed25519Base64) return null;
  const { keyId, ed25519Base64 } = s;
  const base = { schema: "receipt-seal-v1" as const, keyId, ed25519Base64 };
  return typeof s.mlDsa65Base64 === "string" ? { ...base, mlDsa65Base64: s.mlDsa65Base64 } : base;
}

/** Fails closed: no keyring, no digest or no seal is "not trusted". */
export async function checkReceiptSeal(
  keyring: ReceiptKeyring | undefined,
  kind: ReceiptKind,
  digestHex: string,
  seal: unknown,
): Promise<SealCheck> {
  if (!keyring)
    return { trusted: false, reason: "No receipt keyring is available to check the seal." };
  if (!HEX_64.test(digestHex)) return { trusted: false, reason: "Receipt has no valid digest." };
  if (!parseSeal(seal)) {
    return {
      trusted: false,
      reason: "Receipt is not sealed by a trusted key, so anyone could have made it.",
    };
  }
  return keyring.check(kind, digestHex, seal);
}

export interface IntegrityResult {
  readonly verified: boolean;
  readonly violations: readonly string[];
}

export interface SealedResult {
  readonly intact: boolean;
  readonly sealedByTrustedKey: boolean;
  readonly reason: string;
}

/** "Verified" needs both: the receipt is intact, and a trusted key sealed it. */
export function withSealCheck<T extends IntegrityResult>(
  integrity: T,
  seal: SealCheck,
): T & SealedResult {
  const verified = integrity.verified && seal.trusted;
  const reason = integrity.verified
    ? seal.reason
    : (integrity.violations[0] ?? "Receipt integrity check failed.");
  return {
    ...integrity,
    verified,
    intact: integrity.verified,
    sealedByTrustedKey: seal.trusted,
    violations: seal.trusted ? integrity.violations : [...integrity.violations, seal.reason],
    reason,
  };
}
