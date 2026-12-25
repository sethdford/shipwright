/**
 * One-time signatures from hash chains (WOTS-SHA256-w16, 67 chains). Anyone can make one, so it
 * shows only that a receipt is intact; the seal in `receipt-seal.ts` says who made it (ADR-0044).
 */
import { sha256Hex } from "./sha256";

const CHAINS = 67;
const HEX64 = /^[0-9a-f]{64}$/;

/** Keeps the chains of one kind of receipt apart from those of another. */
export type WotsPurpose = "cmp" | "mesh" | "mpr" | "sc";

export interface WotsSignature {
  readonly wotsPublicKeyHex: string;
  readonly wotsPublicKeyChains: readonly string[];
  readonly wotsSignatureChains: readonly string[];
}

function chain(purpose: WotsPurpose, start: string, steps: number, index: number): string {
  let link = start;
  for (let step = 0; step < steps; step++) link = sha256Hex(`${purpose}-wots:${index}:${link}`);
  return link;
}

/** The 64 digits of a digest, and three more for the checksum that stops a digit from growing. */
function digitsOf(digest: string): readonly number[] {
  const digits = Array.from(digest, (digit) => Number.parseInt(digit, 16));
  const checksum = digits.reduce((sum, digit) => sum + 15 - digit, 0);
  return [...digits, (checksum >>> 8) & 0xf, (checksum >>> 4) & 0xf, checksum & 0xf];
}

export function signWots(purpose: WotsPurpose, digest: string, seed: string): WotsSignature {
  if (!HEX64.test(digest)) throw new Error("A WOTS signature needs a digest of 64 hex digits.");
  const secrets = Array.from({ length: CHAINS }, (_, i) => sha256Hex(`${purpose}-sk:${seed}:${i}`));
  const digits = digitsOf(digest);
  const wotsPublicKeyChains = secrets.map((secret, i) => chain(purpose, secret, 15, i));
  return {
    wotsPublicKeyHex: sha256Hex(wotsPublicKeyChains.join(":")),
    wotsPublicKeyChains,
    wotsSignatureChains: secrets.map((secret, i) => chain(purpose, secret, digits[i] ?? 0, i)),
  };
}

const isHex64 = (value: unknown): value is string => typeof value === "string" && HEX64.test(value);

const isChains = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length === CHAINS && value.every(isHex64);

/** What is wrong with a signature that was read from a file. An empty list means that it fits. */
export function wotsProblems(
  purpose: WotsPurpose,
  signature: Partial<WotsSignature> | null | undefined,
  digest: string,
): readonly string[] {
  if (!isHex64(digest)) return ["The signed digest is not 64 lowercase hex digits."];
  const chains = signature?.wotsPublicKeyChains;
  const links = signature?.wotsSignatureChains;
  if (!isChains(chains) || !isChains(links)) {
    return ["WOTS-SHA256-w16 requires 67 public and signature chains of 64 hex digits."];
  }
  const problems: string[] = [];
  if (sha256Hex(chains.join(":")) !== signature?.wotsPublicKeyHex) {
    problems.push("wotsPublicKeyHex mismatch.");
  }
  const digits = digitsOf(digest);
  const broken = links.findIndex(
    (link, i) => chain(purpose, link, 15 - (digits[i] ?? 0), i) !== chains[i],
  );
  if (broken >= 0) problems.push(`WOTS-SHA256-w16 chain #${broken} verification failed.`);
  return problems;
}
