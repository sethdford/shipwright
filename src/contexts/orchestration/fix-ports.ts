/** Port definitions for `shipwright fix`. */
import type { FixRunOptions } from "./domain/fix";

export interface FixIO {
  out(text: string): void;
  err(text: string): void;
}

export interface RepoPipelineOutcome {
  readonly ok: boolean;
  readonly logOutput: string;
  readonly durationSecs: number;
}

export interface FixPort {
  homeDir(): string;
  fixDir(): string;
  readTextFile(path: string): string | null;
  dirExists(path: string): boolean;
  isGitRepo(path: string): boolean;
  listSessionStateFiles(): readonly string[];
  ensureDir(path: string): void;
  writeStateFile(path: string, serializedJson: string): void;
  writeRepoLog(logPath: string, content: string): void;
  runRepoPipeline(
    repoPath: string,
    branchName: string,
    opts: FixRunOptions,
  ): Promise<RepoPipelineOutcome>;
  emitEventLine(
    type: string,
    fields: Readonly<Record<string, string | number>>,
    jsonlLine: string,
  ): Promise<void>;
  nowIso(): string;
  nowEpoch(): number;
}
