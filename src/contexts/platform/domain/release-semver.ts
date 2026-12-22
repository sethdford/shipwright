/**
 * Pure semver and conventional-commit domain logic shared by `changelog` and `release` (F1).
 */

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export interface ParsedCommit {
  readonly sha: string;
  readonly author: string;
  readonly date: string;
  readonly type: string;
  readonly subject: string;
  readonly breaking: boolean;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(raw: string): SemVer | null {
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function formatVersion(v: SemVer, prefix = "v"): string {
  return `${prefix}${v.major}.${v.minor}.${v.patch}`;
}

export function bumpVersion(raw: string, part: "major" | "minor" | "patch"): string | null {
  const v = parseVersion(raw);
  if (!v) return null;
  const prefix = raw.trim().startsWith("v") ? "v" : "";
  if (part === "major") return formatVersion({ major: v.major + 1, minor: 0, patch: 0 }, prefix);
  if (part === "minor")
    return formatVersion({ major: v.major, minor: v.minor + 1, patch: 0 }, prefix);
  return formatVersion({ major: v.major, minor: v.minor, patch: v.patch + 1 }, prefix);
}

export function compareVersions(aRaw: string, bRaw: string): -1 | 0 | 1 | null {
  const a = parseVersion(aRaw);
  const b = parseVersion(bRaw);
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  return 0;
}

export function getCommitType(subject: string): string {
  const m = /^([a-zA-Z]+)(?:\([^)]*\))?!?\s*:/.exec(subject.trim());
  return m?.[1]?.toLowerCase() ?? "other";
}

/** Control characters between fields and commits: a subject or a body can hold anything else. */
const FIELD = "\u001f";
const COMMIT = "\u001e";
export const GIT_LOG_FORMAT = "--pretty=format:%h%x1f%an%x1f%ad%x1f%s%x1f%b%x1e";

export function parseGitLog(raw: string): ParsedCommit[] {
  return raw
    .split(COMMIT)
    .map((record) => record.trimStart().split(FIELD))
    .filter(([sha]) => sha)
    .map(([sha = "", author = "", date = "", subject = "", body = ""]) => ({
      sha,
      author,
      date,
      type: getCommitType(subject),
      subject,
      breaking: /^\w+(\([^)]*\))?!:/.test(subject) || /^BREAKING[ -]CHANGE/m.test(body),
    }));
}

export function recommendBump(commits: readonly ParsedCommit[]): "major" | "minor" | "patch" {
  if (commits.some((c) => c.breaking)) return "major";
  if (commits.some((c) => c.type === "feat")) return "minor";
  return "patch";
}

export function renderChangelogMarkdown(
  fromTag: string,
  toVersion: string,
  commits: readonly ParsedCommit[],
): string {
  const groups: Record<string, ParsedCommit[]> = {
    feat: [],
    fix: [],
    docs: [],
    other: [],
  };
  for (const c of commits) {
    const bucket = groups[c.type] ?? groups.other;
    bucket?.push(c);
  }
  const lines = [`## ${toVersion} (since ${fromTag})`, ""];
  const sections: ReadonlyArray<[string, string]> = [
    ["feat", "### Features"],
    ["fix", "### Bug Fixes"],
    ["docs", "### Documentation"],
    ["other", "### Other Changes"],
  ];
  for (const [key, heading] of sections) {
    const items = groups[key] ?? [];
    if (items.length === 0) continue;
    lines.push(heading);
    for (const item of items) lines.push(`- ${item.subject} (${item.sha.slice(0, 7)})`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}
