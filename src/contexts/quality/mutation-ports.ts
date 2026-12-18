/** Port interfaces for `shipwright mutate`. */
import type { MutationReport } from "./domain/mutation";

export interface MutationIO {
  out(line: string): void;
  err(line: string): void;
}

export interface MutationTestResult {
  readonly passed: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stderr: string;
}

export interface MutationPort {
  nowIso(): string;
  gitDiff(baseRef: string): Promise<string | null>;
  readTextFile(path: string): string | null;
  writeTextFile(path: string, content: string): void;
  runTest(argv: readonly string[], timeoutMs: number): Promise<MutationTestResult>;
  recordReport(report: MutationReport): Promise<void>;
}
