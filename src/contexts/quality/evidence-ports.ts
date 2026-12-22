/** Port interface for `shipwright evidence` (machine-verifiable proof). */

export interface EvidenceHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutSec: number;
}

export interface EvidenceHttpResponse {
  readonly status: number;
  readonly body: string;
  readonly contentType: string;
}

export interface EvidenceShellResult {
  readonly exitCode: number;
  readonly output: string;
  readonly elapsedSec: number;
}

export interface CapturedArtifactInfo {
  readonly destPath: string;
  readonly sha256: string;
}

export interface EvidencePort {
  readonly nowIso: () => string;
  readonly nowEpochSec: () => number;
  readonly defaultDashboardPort: () => number;
  readonly evidenceFilePath: (name: string) => string;
  readonly manifestPath: () => string;
  readonly readPolicyText: () => Promise<string | null>;
  readonly readEvidenceText: (relName: string) => Promise<string | null>;
  readonly writeEvidenceText: (relName: string, text: string) => Promise<void>;
  readonly readRepoFile: (relPath: string) => Promise<string | null>;
  readonly writeRepoFile: (relPath: string, text: string) => Promise<void>;
  readonly runShellCommand: (command: string, timeoutSec: number) => Promise<EvidenceShellResult>;
  readonly runHttpRequest: (req: EvidenceHttpRequest) => Promise<EvidenceHttpResponse>;
  readonly captureArtifactFile: (
    artifactName: string,
    srcPath: string,
  ) => Promise<CapturedArtifactInfo | null>;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
