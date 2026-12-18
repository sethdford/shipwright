/** Port interfaces for `shipwright diff-verify`. */
import type { DiffVerifyReport, ProbeRunOutput } from "./domain/diff-verify";

export interface DiffVerifyIO {
  out(line: string): void;
  err(line: string): void;
}

export interface DiffVerifyPort {
  nowIso(): string;
  runInCurrentTree(argv: readonly string[], timeoutMs: number): Promise<ProbeRunOutput>;
  runInBaseWorktree(
    baseRef: string,
    argv: readonly string[],
    timeoutMs: number,
  ): Promise<ProbeRunOutput | null>;
  recordReport(report: DiffVerifyReport): Promise<void>;
}
