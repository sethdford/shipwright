import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  inferRepoSlug,
  type MinedManifestReport,
  mineHoldoutManifest,
  parseGitNumstatLog,
} from "../domain/eval-miner";
import type { HoldoutSplit } from "../domain/holdout-corpus";

export interface MineRepoOptions {
  readonly repo?: string;
  readonly limit: number;
  readonly since?: string;
  readonly split: "auto" | HoldoutSplit;
  readonly outFile?: string;
}

const LOG_FORMAT = "--format=%x1e%H%x1f%P%x1f%aI%x1f%s%x1f%b%x1f";

async function resolveRepoAndHead(
  ws: WorkspaceStore,
  repoOverride?: string,
): Promise<Result<{ readonly repo: string; readonly headSha: string }, string>> {
  const head = await ws.run(["git", "rev-parse", "HEAD"], { cwd: ws.cwd });
  if (head.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(head.stdout.trim())) {
    return err("not inside a git repository with a valid HEAD commit");
  }
  let repo = repoOverride?.trim() || "";
  if (!repo) {
    const remote = await ws.run(["git", "remote", "get-url", "origin"], { cwd: ws.cwd });
    repo = remote.exitCode === 0 ? inferRepoSlug(remote.stdout) : "local/repo";
  }
  return ok({ repo, headSha: head.stdout.trim() });
}

/**
 * Mines eligible historical bug-fix/feature commits from local git history into a validated
 * W2-23 `HoldoutManifest` (optional `--out` write via F5 `WorkspaceStore`).
 */
export async function mineRepoHoldout(
  ws: WorkspaceStore,
  opts: MineRepoOptions,
): Promise<Result<MinedManifestReport, string>> {
  const meta = await resolveRepoAndHead(ws, opts.repo);
  if (!meta.ok) return meta;
  const scanCount = Math.min(500, Math.max(opts.limit * 5, 40));
  const argv = ["git", "log", "--no-merges", "--numstat", `-n`, String(scanCount), LOG_FORMAT];
  if (opts.since) argv.push(`--since=${opts.since}`);
  const log = await ws.run(argv, { cwd: ws.cwd });
  if (log.exitCode !== 0) {
    const reason = log.stderr.trim() || `exit ${log.exitCode}`;
    return err(`git log failed: ${reason}`);
  }
  const commits = parseGitNumstatLog(log.stdout);
  const report = mineHoldoutManifest(
    {
      repo: meta.value.repo,
      headSha: meta.value.headSha,
      maxCases: opts.limit,
      split: opts.split,
    },
    commits,
  );
  if (opts.outFile) {
    await ws.writeText(opts.outFile, `${JSON.stringify(report.manifest, null, 2)}\n`);
  }
  return ok(report);
}
