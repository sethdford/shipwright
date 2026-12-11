import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

export interface ContextMergedPr {
  readonly title: string;
  readonly authorLogin: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface ContextFilePreview {
  readonly name: string;
  readonly lines: readonly string[];
}

export interface ContextPorts {
  readonly repoDir: string;
  readonly intelligenceCachePath: string;
  readonly memoryRoot: string;
  readonly version: string;
  readonly noGithub: boolean;
  readonly now: () => number;
  readonly randomHex: () => string;
  readonly sha256Prefix12: (input: string) => string;
  readText(path: string): string | null;
  writeText(path: string, content: string): Result<void, AdapterError>;
  removeFile(path: string): boolean;
  exists(path: string): boolean;
  isDir(path: string): boolean;
  join(...parts: string[]): string;
  findMatchingFiles(keywords: readonly string[], limit: number): readonly ContextFilePreview[];
  gitRemoteOrigin(): Promise<string>;
  gitRecentCommits(limit: number): Promise<string>;
  fetchIssueSummary(issueNumber: string): Promise<string | null>;
  listMergedPrs(limit: number): Promise<readonly ContextMergedPr[] | null>;
}
