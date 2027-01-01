import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { Correction } from "./domain/mine-corrections";
import type { PastChange } from "./domain/mine-rules";

/**
 * Where governance documents are read from. `ref` set: the files committed at that git ref, so an agent's
 * uncommitted or later edits cannot change what it is told (the same rule as review memory, #8673).
 * `ref` unset: the tracked files of the working tree.
 */
export interface DocSource {
  readonly root: string;
  readonly ref?: string;
}

export interface RepoDocs {
  /** Repository-relative paths of tracked files under any of these directory prefixes. */
  list(
    source: DocSource,
    prefixes: readonly string[],
  ): Promise<Result<readonly string[], AdapterError>>;
  read(source: DocSource, path: string): Promise<Result<string, AdapterError>>;
}

/** What git remembers about the repository, for finding the rules that it follows (ADR-0101). */
export interface RepoHistory {
  /** The latest changes on the main line, the newest first; a merged pull request is one change. */
  changes(source: DocSource, limit: number): Promise<Result<readonly PastChange[], AdapterError>>;
  /** Tracked files with a line that matches the POSIX extended expression, whatever its case. A search that failed is an error, not an empty list. */
  filesWith(
    source: DocSource,
    expression: string,
  ): Promise<Result<readonly string[], AdapterError>>;
}

/** What people corrected in reviews of this repository. Only people who may push to it count. */
export interface ReviewCorrections {
  corrections(root: string): Promise<Result<readonly Correction[], AdapterError>>;
}
