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
  const m = raw.trim().match(SEMVER_RE);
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
  const m = subject.trim().match(/^([a-zA-Z]+)(?:\([^)]*\))?!?\s*:/);
  return m?.[1]?.toLowerCase() ?? "other";
}

export function parseGitLogLines(raw: string): ParsedCommit[] {
  const out: ParsedCommit[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("|");
    if (parts.length >= 5) {
      const subject = parts[4] ?? "";
      const body = parts[5] ?? "";
      out.push({
        sha: parts[0] ?? "",
        author: parts[1] ?? "",
        date: parts[3] ?? "",
        type: getCommitType(subject),
        subject,
        breaking: subject.includes("!:") || body.includes("BREAKING CHANGE"),
      });
    } else if (parts.length >= 2) {
      const subject = parts[1] ?? "";
      out.push({
        sha: parts[0] ?? "",
        author: "",
        date: "",
        type: getCommitType(subject),
        subject,
        breaking: subject.includes("!:"),
      });
    }
  }
  return out;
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
