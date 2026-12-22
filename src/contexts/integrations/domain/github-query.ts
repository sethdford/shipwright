/**
 * Pure domain logic for `shipwright github` / GitHub GraphQL & REST context (F1 — zero I/O).
 */

export interface CodeownerEntry {
  readonly pattern: string;
  readonly owners: readonly string[];
}

export interface CommitSummary {
  readonly sha: string;
  readonly message: string;
  readonly author: string;
  readonly date: string;
}

export interface AuthorBlameSummary {
  readonly author: string;
  readonly commits: number;
  readonly lastDate: string;
}

export interface ActionRunSummary {
  readonly id: number;
  readonly conclusion: string;
  readonly duration_seconds: number;
}

export function parseGitRemoteSlug(url: string): { owner: string; repo: string } | null {
  const trimmed = url.trim();
  const ssh = /^git@[^:]+:([^/]+)\/([^/\s]+?)(?:\.git)?$/.exec(trimmed);
  if (ssh?.[1] && ssh[2]) return { owner: ssh[1], repo: ssh[2] };
  const https = /^https?:\/\/[^/]+\/([^/]+)\/([^/\s]+?)(?:\.git)?$/.exec(trimmed);
  if (https?.[1] && https[2]) return { owner: https[1], repo: https[2] };
  return null;
}

export function truncateSearchText(text: string, maxLen = 100): string {
  return text.length > maxLen ? text.slice(0, maxLen) : text;
}

export function parseCodeowners(content: string): CodeownerEntry[] {
  const entries: CodeownerEntry[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const pattern = parts[0];
    const owners = parts.slice(1);
    if (pattern && owners.length > 0) {
      entries.push({ pattern, owners });
    }
  }
  return entries;
}

export function summarizeCommitHistory(rawJson: string): CommitSummary[] {
  try {
    const parsed = JSON.parse(rawJson) as Array<{
      sha?: string;
      commit?: { message?: string; author?: { name?: string; date?: string } };
    }>;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((c) => ({
      sha: (c.sha ?? "").slice(0, 7),
      message: (c.commit?.message ?? "").split("\n")[0] ?? "",
      author: c.commit?.author?.name ?? "unknown",
      date: c.commit?.author?.date ?? "",
    }));
  } catch {
    return [];
  }
}

export function aggregateBlameAuthors(rawJson: string): AuthorBlameSummary[] {
  const commits = summarizeCommitHistory(rawJson);
  const byAuthor = new Map<string, { commits: number; lastDate: string }>();
  for (const c of commits) {
    const prev = byAuthor.get(c.author);
    if (!prev) {
      byAuthor.set(c.author, { commits: 1, lastDate: c.date });
    } else {
      byAuthor.set(c.author, {
        commits: prev.commits + 1,
        lastDate: c.date.localeCompare(prev.lastDate) >= 0 ? c.date : prev.lastDate,
      });
    }
  }
  return [...byAuthor.entries()]
    .map(([author, v]) => ({ author, commits: v.commits, lastDate: v.lastDate }))
    .sort((a, b) => b.commits - a.commits);
}

export function summarizeActionRuns(rawJson: string): ActionRunSummary[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      workflow_runs?: Array<{
        id?: number;
        conclusion?: string;
        created_at?: string;
        updated_at?: string;
      }>;
    };
    const runs = parsed.workflow_runs ?? [];
    return runs.map((r) => {
      const start = r.created_at ? Date.parse(r.created_at) : 0;
      const end = r.updated_at ? Date.parse(r.updated_at) : start;
      const dur =
        Number.isFinite(end - start) && end >= start ? Math.round((end - start) / 1000) : 0;
      return {
        id: Number(r.id ?? 0),
        conclusion: r.conclusion ?? "unknown",
        duration_seconds: dur,
      };
    });
  } catch {
    return [];
  }
}

/** The text of a file from GitHub's contents API, which sends it in base64. */
export function decodeContents(rawJson: string): string {
  const { content = "" } = JSON.parse(rawJson) as { content?: string };
  const bytes = Uint8Array.from(atob(content.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export interface SimilarIssue {
  readonly number: number;
  readonly title: string;
  readonly state: string;
}

export function parseSearch(rawJson: string): SimilarIssue[] {
  const { items = [] } = JSON.parse(rawJson) as { items?: readonly SimilarIssue[] };
  return items.map(({ number, title, state }) => ({ number, title, state }));
}

interface HistoryCount {
  readonly data?: {
    readonly repository?: {
      readonly defaultBranchRef?: {
        readonly target?: { readonly history?: { readonly totalCount?: number } };
      };
    };
  };
}

export function parseCount(rawJson: string): number {
  const { data } = JSON.parse(rawJson) as HistoryCount;
  return data?.repository?.defaultBranchRef?.target?.history?.totalCount ?? 0;
}
