import { join } from "node:path";
import type { SafetyPorts } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { GhGithubWriter } from "../github/gh-github-writer";
import { GhOpenIssues } from "../github/gh-open-issues";
import { GhPauseLabel } from "../github/gh-pause-label";
import { GhPullRequests } from "../github/gh-pull-requests";
import { GhRunHistory } from "../github/gh-run-history";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { inFolder } from "../process/in-folder";
import { DurabilityCostLedger } from "../state/durability-cost-ledger";
import { FilePauseFlag } from "../state/file-pause-flag";
/** Adapters for the safety commands (ADR-0007). */
export function buildSafetyPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  /** The checkout that the questions to GitHub are about; without it, the working folder. */
  cwd?: string,
): SafetyPorts & { readonly runner: ProcessRunner } {
  // Files shared with the bash daemon live in ~/.shipwright, which bash uses even when
  // SHIPWRIGHT_STATE_DIR is set (spec §9); read them where bash writes them.
  const legacyDir = join(resolvePaths(env).home, ".shipwright");
  const runner = inFolder(new BunProcessRunner(), cwd);
  return {
    runner,
    now: () => Date.now(),
    durability,
    runs: new GhRunHistory(runner),
    pauseFlag: new FilePauseFlag(join(legacyDir, "daemon-pause.flag")),
    pauseLabel: new GhPauseLabel(runner),
    github: new GhGithubWriter(runner, durability.sideEffects),
    costs: new DurabilityCostLedger(durability, resolvePaths(env).home),
    pulls: new GhPullRequests(runner),
    issues: new GhOpenIssues(runner),
  };
}
