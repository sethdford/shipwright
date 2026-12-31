import type { RepoFactsPort } from "../../contexts/delivery";
import { addedLines, brokenRules, loadGuidance } from "../../contexts/governance";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { GitRepoDocs } from "../git/git-repo-docs";
import { NodeFileReader } from "../state/node-file-reader";
import { GitPipelineOps } from "./git-pipeline-ops";

const OFF = new Set(["off", "0", "false", "no"]);
const MAX_DIFF = 4_000_000;

/** Holds a branch against the rules on its base. Undefined when the governance pack is switched off. */
export function foundRules(
  env: Readonly<Record<string, string | undefined>>,
  runner: ProcessRunner,
): RepoFactsPort["brokenRules"] {
  if (OFF.has(env.SHIPWRIGHT_GOVERNANCE?.trim().toLowerCase() ?? "")) return undefined;
  const git = new GitPipelineOps(runner, env);
  return async (root, baseBranch) => {
    const docs = new GitRepoDocs(runner, new NodeFileReader());
    const guidance = await loadGuidance(docs, { root, ref: baseBranch });
    if (!guidance.ok || !guidance.value.docs.some((d) => d.check)) return [];
    const paths = await git.changedFiles(root, baseBranch);
    if (!paths) return [];
    const added = addedLines(await git.diffText(root, baseBranch, MAX_DIFF));
    return brokenRules(guidance.value.docs, { paths, added });
  };
}
