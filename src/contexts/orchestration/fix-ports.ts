import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** Generic text & directory filesystem port for orchestration commands (no JSON logic). */
export interface OrchestrationFsPort {
  exists(path: string): boolean;
  isDir(path: string): boolean;
  readText(path: string): Result<string, AdapterError>;
  writeText(path: string, content: string): Result<void, AdapterError>;
  appendText(path: string, content: string): Result<void, AdapterError>;
  removeFile(path: string): Result<void, AdapterError>;
  listDir(dir: string): readonly string[];
  mkdirp(dir: string): void;
  expandHome(path: string): string;
  basename(path: string): string;
  dirname(path: string): string;
  join(...parts: string[]): string;
}

export interface FixRepoRunSpec {
  readonly repoPath: string;
  readonly branchName: string;
  readonly goal: string;
  readonly template: string;
  readonly model: string;
  readonly effort: string;
  readonly fallbackModel: string;
}

export interface FixRepoRunOutcome {
  readonly exitCode: number;
  readonly output: string;
}

export interface FixRepoRunner {
  runRepoFix(spec: FixRepoRunSpec): Promise<FixRepoRunOutcome>;
}

export interface FixPorts {
  readonly durability: Durability;
  readonly fs: OrchestrationFsPort;
  readonly runner: FixRepoRunner;
  readonly now: () => number;
  readonly fixDir: string;
  readonly eventsPath: string;
}
