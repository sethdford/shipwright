import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** The branch merged with the current base. Only git objects are written: no branch moves. */
export type BaseMerge =
  /** The branch already holds the base. */
  | { readonly kind: "current" }
  | { readonly kind: "clean"; readonly commit: string }
  | {
      readonly kind: "conflict";
      readonly head: string;
      readonly base: string;
      /** A commit whose conflicted files hold conflict markers. It must never be pushed. */
      readonly commit: string;
      readonly files: readonly string[];
      /** Conflicts without markers: a binary file, or one side deleted the file. */
      readonly unmarked: readonly string[];
    };

export type BaseConflict = Extract<BaseMerge, { kind: "conflict" }>;

/** Brings a branch up to date with its base (ADR-0049). */
export interface BaseMergePort {
  merge(cwd: string, baseBranch: string): Promise<Result<BaseMerge, AdapterError>>;
  /** Moves the checked-out branch forward to `commit`; fails when that is not a fast-forward. */
  advance(cwd: string, commit: string): Promise<Result<void, AdapterError>>;
  /** A throwaway trusted checkout of `commit`, so a half-merged tree never reaches the real one. */
  openDraft(cwd: string, commit: string): Promise<Result<string, AdapterError>>;
  closeDraft(cwd: string, draft: string): Promise<void>;
  /** The draft's tree as one merge commit of head and base; refused while markers are left. */
  seal(
    draft: string,
    conflict: BaseConflict,
    message: string,
  ): Promise<Result<string, AdapterError>>;
  /** Whether the branch holds a sealed merge that its base does not have. True when that is unknown. */
  holdsResolvedConflict(cwd: string, baseBranch: string): Promise<boolean>;
}
