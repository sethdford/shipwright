/**
 * Wave E5: Anti-Gaming Hermetic Worktree Sanitizer.
 * Strips git reflogs, remote tracking refs, tags, and ephemeral commit metadata
 * from an agent worktree before untrusted build execution so agents cannot inspect
 * future commits, sibling solutions, or benchmark history.
 */

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface AntiGamingScrubReport {
  readonly worktreeDir: string;
  readonly gitDir: string | null;
  readonly scrubbedPaths: readonly string[];
  readonly hermetic: boolean;
}

const SCRUB_TARGETS = [
  "logs",
  "refs/remotes",
  "refs/tags",
  "FETCH_HEAD",
  "ORIG_HEAD",
  "COMMIT_EDITMSG",
  "packed-refs",
];

function resolveGitDir(worktreeDir: string): string | null {
  const dotGit = join(worktreeDir, ".git");
  if (!existsSync(dotGit)) return null;
  const st = statSync(dotGit);
  if (st.isDirectory()) return dotGit;
  const raw = readFileSync(dotGit, "utf8");
  const m = /^gitdir:\s*(\S.*)$/m.exec(raw);
  if (!m?.[1]) return null;
  return resolve(worktreeDir, m[1].trim());
}

export function scrubWorktreeHistory(worktreeDir: string): AntiGamingScrubReport {
  const gitDir = resolveGitDir(worktreeDir);
  if (!gitDir) {
    return { worktreeDir, gitDir: null, scrubbedPaths: [], hermetic: true };
  }
  const scrubbedPaths: string[] = [];
  for (const rel of SCRUB_TARGETS) {
    const full = join(gitDir, rel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
      scrubbedPaths.push(rel);
    }
  }
  const hermetic = !existsSync(join(gitDir, "logs")) && !existsSync(join(gitDir, "refs/tags"));
  return { worktreeDir, gitDir, scrubbedPaths, hermetic };
}
