/** What the next release would hold: the commits since the last tag, and the version they ask for. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  bumpVersion,
  GIT_LOG_FORMAT,
  type ParsedCommit,
  parseGitLog,
  recommendBump,
  renderChangelogMarkdown,
} from "../domain/release-semver";

export interface NextRelease {
  readonly from: string;
  readonly version: string;
  readonly bump: "major" | "minor" | "patch";
  readonly commits: readonly ParsedCommit[];
  readonly notes: string;
}

const NEVER_RELEASED = "v0.0.0";

export async function lastTag(ws: WorkspaceStore): Promise<string | undefined> {
  const r = await ws.run(["git", "describe", "--tags", "--abbrev=0"], { timeoutMs: 5_000 });
  return r.exitCode === 0 ? r.stdout.trim() || undefined : undefined;
}

export async function nextRelease(ws: WorkspaceStore): Promise<NextRelease> {
  const tag = await lastTag(ws);
  const range = tag ? [`${tag}..HEAD`] : [];
  const log = await ws.run(["git", "log", GIT_LOG_FORMAT, "--date=short", ...range], {
    timeoutMs: 10_000,
  });
  if (log.exitCode !== 0) throw new Error(`git log failed: ${log.stderr.trim()}`);
  const from = tag ?? NEVER_RELEASED;
  const commits = parseGitLog(log.stdout);
  const bump = recommendBump(commits);
  const version = bumpVersion(from, bump) ?? "v0.1.0";
  return { from, version, bump, commits, notes: renderChangelogMarkdown(from, version, commits) };
}
