import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

export interface CiFileStore {
  exists(path: string): boolean;
  readText(path: string): Result<string, AdapterError>;
  writeText(path: string, content: string): Result<void, AdapterError>;
  listWorkflowFiles(dir: string): readonly string[];
  basename(path: string): string;
  resolveCwd(path: string): string;
  join(...parts: string[]): string;
}

export interface CiPorts {
  readonly durability: Durability;
  readonly fs: CiFileStore;
  readonly gitRemoteUrl: (repoDir: string) => Promise<string | null>;
  readonly appendEventLine: (line: string) => void;
  readonly repoDir: string;
  readonly version: string;
  readonly now: () => number;
}
