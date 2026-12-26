/**
 * Moonshot 5 (ADR-0073): Multi-Witness C2SP Transparency Quorum & Equivocation Detector.
 *
 * Enforces C2SP origin syntax (no newlines/control chars), exact noteText 1:1 binding,
 * lowercase 64-hex SHA-256 roots, and deduplication across keyId, publicKeyPem, AND witnessName.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface WitnessIdentity {
  readonly name: string;
  readonly keyId: string;
  readonly publicKeyPem: string;
}

export interface CheckpointBody {
  readonly origin: string;
  readonly treeSize: number;
  readonly rootHashHex: string;
}

export interface WitnessSignature {
  readonly witnessName: string;
  readonly keyId: string;
  readonly signatureHex: string;
}

export interface SignedCheckpointNote {
  readonly body: CheckpointBody;
  readonly noteText: string;
  readonly signatures: readonly WitnessSignature[];
}

export type WitnessSigVerifier = (
  publicKeyPem: string,
  canonicalBody: string,
  signatureHex: string,
) => boolean;

export interface QuorumVerdict {
  readonly verified: boolean;
  readonly origin: string;
  readonly treeSize: number;
  readonly validWitnessCount: number;
  readonly threshold: number;
  readonly validWitnesses: readonly string[];
  readonly violations: readonly string[];
}

export interface EquivocationProof {
  readonly equivocated: boolean;
  readonly origin: string;
  readonly reason: string;
  readonly evidenceDigest: string;
}

const VALID_ORIGIN_RE = /^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)*$/;
const LOWER_SHA256_RE = /^[0-9a-f]{64}$/;

export function formatC2spCheckpointBody(body: CheckpointBody): string {
  return `${body.origin}\n${body.treeSize}\n${body.rootHashHex.toLowerCase()}\n`;
}

export function formatSignedCheckpointNote(
  body: CheckpointBody,
  signatures: readonly WitnessSignature[],
): SignedCheckpointNote {
  const canonical = formatC2spCheckpointBody(body);
  const sigLines = signatures.map((s) => `— ${s.witnessName} ${s.keyId}:${s.signatureHex}`);
  return {
    body,
    noteText: `${canonical}\n${sigLines.join("\n")}\n`,
    signatures,
  };
}

function buildWitnessIndex(
  trustedWitnesses: readonly WitnessIdentity[],
  violations: string[],
): Map<string, WitnessIdentity> {
  const map = new Map<string, WitnessIdentity>();
  for (const w of trustedWitnesses) {
    if (map.has(w.keyId)) violations.push(`Duplicate trusted witness keyId: ${w.keyId}`);
    else map.set(w.keyId, w);
  }
  return map;
}

function validateCheckpointHeader(
  note: SignedCheckpointNote,
  threshold: number,
  violations: string[],
): void {
  if (!VALID_ORIGIN_RE.test(note.body.origin)) {
    violations.push("Invalid C2SP origin (must not contain whitespace/newlines/control chars)");
  }
  if (!Number.isInteger(note.body.treeSize) || note.body.treeSize < 1) {
    violations.push(`Invalid treeSize: ${String(note.body.treeSize)}`);
  }
  if (!LOWER_SHA256_RE.test(note.body.rootHashHex)) {
    violations.push("Checkpoint rootHashHex must be 64 lowercase hex chars");
  }
  if (!Number.isInteger(threshold) || threshold < 1) {
    violations.push("Quorum threshold must be >= 1");
  }
  if (note.noteText !== formatSignedCheckpointNote(note.body, note.signatures).noteText) {
    violations.push("noteText does not exactly match canonical C2SP note and signatures");
  }
}

function collectValidWitnesses(
  sigs: readonly WitnessSignature[],
  witnessByKey: ReadonlyMap<string, WitnessIdentity>,
  canonical: string,
  verifySig: WitnessSigVerifier,
  violations: string[],
): string[] {
  const seenKeys = new Set<string>();
  const seenPems = new Set<string>();
  const seenNames = new Set<string>();
  const valid: string[] = [];
  for (const sig of sigs) {
    const w = witnessByKey.get(sig.keyId);
    if (!w || w.name !== sig.witnessName) {
      violations.push(`Unknown or mismatched witness: ${sig.witnessName} (${sig.keyId})`);
      continue;
    }
    if (seenKeys.has(sig.keyId) || seenPems.has(w.publicKeyPem) || seenNames.has(w.name)) {
      violations.push(`Duplicate witness key/identity rejected: ${w.name} (${sig.keyId})`);
      continue;
    }
    if (!verifySig(w.publicKeyPem, canonical, sig.signatureHex)) {
      violations.push(`Invalid signature from witness: ${w.name}`);
      continue;
    }
    seenKeys.add(sig.keyId);
    seenPems.add(w.publicKeyPem);
    seenNames.add(w.name);
    valid.push(w.name);
  }
  return valid;
}

export function verifyWitnessQuorum(
  note: SignedCheckpointNote,
  trustedWitnesses: readonly WitnessIdentity[],
  threshold: number,
  verifySig: WitnessSigVerifier,
): QuorumVerdict {
  const violations: string[] = [];
  validateCheckpointHeader(note, threshold, violations);
  const canonical = formatC2spCheckpointBody(note.body);
  const witnessByKey = buildWitnessIndex(trustedWitnesses, violations);
  const validWitnesses = collectValidWitnesses(
    note.signatures,
    witnessByKey,
    canonical,
    verifySig,
    violations,
  );
  if (validWitnesses.length < threshold) {
    violations.push(`Quorum not met: ${validWitnesses.length}/${threshold} valid witnesses`);
  }
  return {
    verified: violations.length === 0,
    origin: note.body.origin,
    treeSize: note.body.treeSize,
    validWitnessCount: validWitnesses.length,
    threshold,
    validWitnesses,
    violations,
  };
}

const eqProof = (
  equivocated: boolean,
  origin: string,
  reason: string,
  evidenceDigest = "",
): EquivocationProof => ({ equivocated, origin, reason, evidenceDigest });

export function detectCheckpointEquivocation(
  first: CheckpointBody,
  second: CheckpointBody,
): EquivocationProof {
  if (first.origin !== second.origin) return eqProof(false, first.origin, "Different log origins");
  const [r1, r2] = [first.rootHashHex.toLowerCase(), second.rootHashHex.toLowerCase()];
  if (first.treeSize === second.treeSize && r1 !== r2) {
    const d = sha256Hex(JSON.stringify(["equivocation", first.origin, first.treeSize, r1, r2]));
    return eqProof(true, first.origin, `Split-view at treeSize=${first.treeSize}`, d);
  }
  if (first.treeSize > second.treeSize) {
    const d = sha256Hex(
      JSON.stringify(["rollback", first.origin, first.treeSize, second.treeSize, r1, r2]),
    );
    return eqProof(true, first.origin, `Rollback ${first.treeSize} -> ${second.treeSize}`, d);
  }
  return eqProof(false, first.origin, "Monotonic and non-conflicting");
}
