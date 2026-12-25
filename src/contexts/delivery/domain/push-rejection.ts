import type { AdapterError } from "../../../shared/kernel/ports";

/**
 * Git refused the push because origin's branch has commits this run does not: most often an earlier
 * run or retry of the same issue. A protected branch or a hook (`[remote rejected]`) is not this.
 */
const BEHIND_ORIGIN = /!\s*\[rejected\][^\n]*\((?:non-fast-forward|fetch first|stale info)\)/;

/**
 * One line that says what a person must do about a push origin refused as behind it, or null when
 * the failure is something else and its own message should stand. Shipwright does not force-push:
 * the branch on origin may hold a person's commits or an open PR.
 */
export function branchRejectedReason(branch: string, e: AdapterError): AdapterError | null {
  if (!BEHIND_ORIGIN.test(e.message)) return null;
  return {
    kind: e.kind,
    message:
      `push of ${branch} rejected: origin already has commits on ${branch} that this run does not have ` +
      `(likely an earlier run of the same issue). Delete the remote branch with ` +
      `\`git push origin --delete ${branch}\`, or merge or close its open PR, then re-run.`,
  };
}
