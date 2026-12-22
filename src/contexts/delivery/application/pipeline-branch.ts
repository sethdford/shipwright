import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import type { BaseMergePort } from "../base-merge-port";
import type { PipelinePorts } from "../pipeline-ports";

interface BranchContext {
  readonly repoRoot: string;
  readonly opts: { readonly noGithub?: boolean };
  readonly ports: Pick<PipelinePorts, "git" | "baseMerge">;
  readonly emit: (line: string) => void;
}

/**
 * Checks the run's branch out. A branch left by an earlier run still stands on the base of that
 * time, so it gets the base's new commits when they fit (ADR-0049).
 */
export async function openBranch(
  ctx: BranchContext,
  branch: string,
  baseBranch: string,
): Promise<Result<void, AdapterError>> {
  const { git, baseMerge } = ctx.ports;
  const reused = (await git.branchExists?.(ctx.repoRoot, branch)) ?? false;
  const checked = await git.checkoutNewBranch(ctx.repoRoot, branch);
  if (checked.ok && reused && baseMerge && !ctx.opts.noGithub) {
    ctx.emit(`  Branch ${branch} ${await catchUp(baseMerge, ctx.repoRoot, baseBranch)}`);
  }
  return checked;
}

async function catchUp(port: BaseMergePort, repoRoot: string, baseBranch: string): Promise<string> {
  const merge = await port.merge(repoRoot, baseBranch);
  if (merge.ok && merge.value.kind === "current") return `already holds ${baseBranch}`;
  const moved =
    merge.ok && merge.value.kind === "clean"
      ? await port.advance(repoRoot, merge.value.commit)
      : null;
  return moved?.ok
    ? `brought up to date with ${baseBranch}`
    : `does not take ${baseBranch} as it is; the build stage resolves that first`;
}
