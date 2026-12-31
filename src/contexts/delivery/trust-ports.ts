/** Ports for `shipwright trust` signed attestations & 3-tier risk evaluation (F2). */
import type { Result } from "../../shared/kernel/result";
import type { CountedSize } from "./domain/change-size";
import type { AttestationSignature } from "./domain/proof-attestation";

export interface GitDiffScope {
  readonly files: readonly string[];
  /** What counts toward the size limit. */
  readonly size: CountedSize;
}

export interface SigstoreSignRequest {
  readonly oidcIssuer?: string;
  readonly oidcSubject?: string;
  readonly fulcioUrl?: string;
  readonly rekorUrl?: string;
}

export interface SigstoreVerifyResult {
  readonly verified: true;
  readonly logIndex: number;
  readonly payloadBase64: string;
  readonly oidcIssuer: string;
  readonly oidcSubject: string;
  /** The log index is the signer's claim; inclusion in the public log is not checked. */
  readonly transparencyLogChecked: false;
}

export interface TrustIO {
  out(line: string): void;
  err(line: string): void;
}

export interface TrustPort {
  sha256Hex(text: string): string;
  signPayload(payloadBase64: string, keyId: string): Promise<AttestationSignature>;
  verifyPayload(payloadBase64: string, sig: AttestationSignature): Promise<boolean>;
  signSigstoreBundle?(
    payloadBase64: string,
    opts: SigstoreSignRequest,
  ): Promise<Result<string, string>>;
  verifySigstoreBundle?(
    bundleJson: string,
    expectedIssuer: string,
    expectedSubjectPattern: string,
  ): Promise<Result<SigstoreVerifyResult, string>>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  gitDiffScope(baseRef: string): Promise<GitDiffScope>;
  nowIso(): string;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}
