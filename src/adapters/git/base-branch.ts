/**
 * What a branch is compared with and started from. The local base branch only moves when somebody
 * pulls, so on a machine that runs unattended the copy on `origin` is the one that is up to date.
 */
import type { AdapterError, ProcessResult } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/** Runs git in one checkout. */
export type GitRun = (args: readonly string[]) => Promise<ProcessResult>;

const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

export const isBranchName = (name: string): boolean => BRANCH.test(name);

export async function isCommit(git: GitRun, ref: string): Promise<boolean> {
  const spec = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`];
  return (await git(spec)).exitCode === 0;
}

/**
 * The local base branch, or its copy on `origin` when that is ahead or the only one; null when
 * neither exists. A local base with commits of its own stays the base.
 */
export async function newestBase(git: GitRun, baseBranch: string): Promise<string | null> {
  const remote = `origin/${baseBranch}`;
  const hasRemote = await isCommit(git, remote);
  if (!(await isCommit(git, baseBranch))) return hasRemote ? remote : null;
  if (!hasRemote) return baseBranch;
  const behind = await git(["merge-base", "--is-ancestor", baseBranch, remote]);
  return behind.exitCode === 0 ? remote : baseBranch;
}

/** Updates `origin/<base>`. Without an `origin` there is nothing to update. */
export async function fetchBase(
  git: GitRun,
  baseBranch: string,
): Promise<Result<void, AdapterError>> {
  if (!isBranchName(baseBranch)) {
    return err({ kind: "failed", message: `not a usable branch: ${baseBranch}` });
  }
  if ((await git(["remote", "get-url", "origin"])).exitCode !== 0) return ok(undefined);
  const spec = `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`;
  const r = await git(["fetch", "--quiet", "--no-tags", "origin", spec]);
  if (r.exitCode === 0 && !r.timedOut) return ok(undefined);
  const why = r.stderr.trim().split("\n").pop() || "git fetch failed";
  return err({ kind: "failed", message: `cannot fetch ${baseBranch} from origin: ${why}` });
}
