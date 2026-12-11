// Pure parsers for git worktree diffs/file lists and GitHub issue/PR summaries.

export interface WorktreeDiffStats {
  files_changed: number;
  insertions: number;
  deletions: number;
}

export function parseWorktreeStat(statRaw: string): WorktreeDiffStats {
  const stats = { files_changed: 0, insertions: 0, deletions: 0 };
  const statMatch = statRaw.match(
    /(\d+) files? changed(?:, (\d+) insertions?[^,]*)?(?:, (\d+) deletions?)?/,
  );
  if (statMatch) {
    stats.files_changed = parseInt(statMatch[1], 10) || 0;
    stats.insertions = parseInt(statMatch[2], 10) || 0;
    stats.deletions = parseInt(statMatch[3], 10) || 0;
  }
  return stats;
}

const STATUS_NAMES: Record<string, string> = {
  A: "added",
  D: "deleted",
  M: "modified",
};

export function parseWorktreeChangedFiles(
  raw: string,
): Array<{ path: string; status: string }> {
  const files: Array<{ path: string; status: string }> = [];
  if (!raw) return files;
  for (const line of raw.split("\n")) {
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const code = parts[0].trim();
    files.push({
      path: parts.slice(1).join("\t"),
      status: STATUS_NAMES[code] ?? code,
    });
  }
  return files;
}

export function formatGithubIssueSummary(
  issue: Record<string, unknown>,
  prs: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const pr = prs.length > 0 ? prs[0] : null;
  const checks = pr
    ? ((pr.statusCheckRollup as Array<Record<string, string>>) || []).map(
        (c) => ({
          name: c.name || c.context || "",
          status: (c.conclusion || c.state || "pending").toLowerCase(),
        }),
      )
    : [];
  return {
    configured: true,
    issue_title: issue.title || "",
    issue_state: String(issue.state || "").toLowerCase(),
    issue_url: issue.url || "",
    pr_number: pr ? (pr.number as number) : null,
    pr_state: pr ? String(pr.state || "").toLowerCase() : null,
    pr_url: pr ? (pr.url as string) || "" : null,
    checks,
  };
}
