/** Ports for `shipwright trust` signed attestations & 3-tier risk evaluation (F2). */
import type { AttestationSignature } from "./domain/proof-attestation";

export interface GitDiffScope {
  readonly files: readonly string[];
  readonly linesChanged: number;
}

export interface TrustPort {
  sha256Hex(text: string): string;
  signPayload(payloadBase64: string, keyId: string): Promise<AttestationSignature>;
  verifyPayload(payloadBase64: string, sig: AttestationSignature): Promise<boolean>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  gitDiffScope(baseRef: string): Promise<GitDiffScope>;
  nowIso(): string;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}
