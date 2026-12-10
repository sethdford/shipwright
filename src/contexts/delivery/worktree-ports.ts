import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** I/O port for `shipwright worktree` (git worktree operations and `.worktrees/` directory). */
export interface AgentWorktreePort {
  /** Absolute path to the git repository root, or `not_found` when outside a git repo. */
  repoRoot(): Promise<Result<string, AdapterError>>;
  /** Names of direct subdirectories inside `<repoRoot>/.worktrees`, sorted. Empty if missing. */
  listWorktreeDirs(worktreeDir: string): Promise<readonly string[]>;
  dirExists(path: string): Promise<boolean>;
  ensureDir(path: string): Promise<void>;
  /** Adds `.worktrees/` to `<repoRoot>/.gitignore` if absent. Returns true when appended. */
  ensureGitignore(repoRoot: string): Promise<boolean>;
  /** Current branch name (falls back to `"main"`). */
  currentBranch(repoRoot: string): Promise<string>;
  /** Commit count for `from..to`, or null when either ref cannot be resolved. */
  revCount(repoRoot: string, fromRef: string, toRef: string): Promise<number | null>;
  isDirty(worktreePath: string): Promise<boolean>;
  verifyBranch(repoRoot: string, branch: string): Promise<boolean>;
  /** Best-effort `git branch <branch> HEAD` (succeeds even if branch already exists). */
  createBranch(repoRoot: string, branch: string): Promise<void>;
  addWorktree(
    repoRoot: string,
    worktreePath: string,
    branch: string,
  ): Promise<Result<void, AdapterError>>;
  /** Runs `git fetch origin main` (best effort) and `git merge origin/main --no-edit`. */
  syncWithMain(worktreePath: string): Promise<Result<void, AdapterError>>;
  mergeBranch(repoRoot: string, branch: string): Promise<Result<void, AdapterError>>;
  /** Returns true when `git worktree remove --force` succeeded cleanly. */
  removeWorktreeGit(repoRoot: string, worktreePath: string): Promise<boolean>;
  forceRemoveDir(path: string): Promise<void>;
  pruneWorktrees(repoRoot: string): Promise<void>;
  deleteBranch(repoRoot: string, branch: string): Promise<void>;
  dirSizeMb(path: string): Promise<number>;
  removeDirIfEmpty(path: string): Promise<void>;
}
