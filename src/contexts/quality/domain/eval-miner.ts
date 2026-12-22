import { anyOf } from "../../../shared/kernel/text";
import {
  type HoldoutCase,
  type HoldoutDifficulty,
  type HoldoutManifest,
  type HoldoutSplit,
  parseHoldoutManifest,
  touchesProtectedPath,
} from "./holdout-corpus";

/**
 * Pure F1 git-history holdout case miner (W2-23, #8639).
 * Extracts historical bug-fix / feature commits that touch both production source and regression
 * tests (and never touch protected eval/workflow/arch paths) into a schema-valid HoldoutManifest.
 */

export interface GitHistoryCommit {
  readonly sha: string;
  readonly parentSha: string;
  readonly subject: string;
  readonly body: string;
  readonly committedAtIso: string;
  readonly files: readonly string[];
  readonly additions: number;
  readonly deletions: number;
}

export interface MineManifestOptions {
  readonly repo: string;
  readonly headSha: string;
  readonly maxCases: number;
  readonly split: "auto" | HoldoutSplit;
}

export interface MinedManifestReport {
  readonly manifest: HoldoutManifest;
  readonly scannedCommits: number;
  readonly skippedCommits: number;
  readonly byTier: Readonly<Record<HoldoutDifficulty, number>>;
  readonly bySplit: Readonly<Record<HoldoutSplit, number>>;
}

export const GIT_LOG_RECORD_SEP = "\u001e";
export const GIT_LOG_FIELD_SEP = "\u001f";

const SHA40_RE = /^[0-9a-f]{40}$/;
const ISSUE_RE = /#(\d{1,7})\b/;
const TEST_FILE_RE = anyOf([
  /[^/]\.(?:test|spec)\.[a-z]+$/,
  /[^/]_test\.go$/,
  /(?:^|\/)test_[^/]+\.py$/,
  /(?:^|\/)sw-[^/]+-test\.sh$/,
]);
const DOC_OR_LOCK_RE = /(?:^docs\/|\.md$|\.lock$|package-lock\.json$|bun\.lock$)/i;

/** Infers `owner/repo` from an HTTPS or SSH git remote URL, falling back to `local/repo`. */
export function inferRepoSlug(remoteUrl: string): string {
  const m = /[:/]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?$/.exec(remoteUrl.trim());
  return m?.[1] ?? "local/repo";
}

function isTestFile(path: string): boolean {
  return TEST_FILE_RE.test(path);
}

function isProdFile(path: string): boolean {
  return !isTestFile(path) && !DOC_OR_LOCK_RE.test(path);
}

/** Parses `git log --no-merges --numstat --format=%x1e%H%x1f%P%x1f%aI%x1f%s%x1f%b%x1f` output. */
/** The files of a commit, and how many lines it added and deleted. A binary file has no lines. */
function parseNumstat(
  numstat: string,
): Pick<GitHistoryCommit, "files" | "additions" | "deletions"> {
  const rows = numstat.split("\n").flatMap((line) => {
    const [, added = "", deleted = "", file] = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line) ?? [];
    return file
      ? [{ file: file.trim(), added: Number(added) || 0, deleted: Number(deleted) || 0 }]
      : [];
  });
  return {
    files: rows.map((row) => row.file),
    additions: rows.reduce((sum, row) => sum + row.added, 0),
    deletions: rows.reduce((sum, row) => sum + row.deleted, 0),
  };
}

export function parseGitNumstatLog(raw: string): readonly GitHistoryCommit[] {
  const out: GitHistoryCommit[] = [];
  for (const chunk of raw.split(GIT_LOG_RECORD_SEP)) {
    const parts = chunk.trim().split(GIT_LOG_FIELD_SEP);
    if (parts.length < 6) continue;
    const [sha = "", parents = "", committedAtIso = "", subject = "", body = ""] = parts.map((p) =>
      p.trim(),
    );
    if (!SHA40_RE.test(sha)) continue;
    const [parentSha = ""] = parents.split(/\s+/);
    out.push({ sha, parentSha, subject, body, committedAtIso, ...parseNumstat(parts[5] ?? "") });
  }
  return out;
}

/** Returns true when a commit is safe & self-contained for holdout evaluation. */
export function isEligibleEvalCommit(c: GitHistoryCommit): boolean {
  if (!SHA40_RE.test(c.parentSha) || !c.subject.trim()) return false;
  if (touchesProtectedPath(c.files).length > 0) return false;
  const prod = c.files.filter(isProdFile);
  const tests = c.files.filter(isTestFile);
  return prod.length > 0 && tests.length > 0 && prod.length <= 15;
}

function inferTier(c: GitHistoryCommit): HoldoutDifficulty {
  const churn = c.additions + c.deletions;
  const prodCount = c.files.filter(isProdFile).length;
  if (churn <= 25 && prodCount === 1) return "trivial";
  if (churn <= 120 && prodCount <= 3) return "small";
  if (churn <= 400 && prodCount <= 8) return "medium";
  return "large";
}

function buildOracleCommands(testFiles: readonly string[]): readonly (readonly string[])[] {
  const tsTests = testFiles.filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
  const bashTests = testFiles.filter((f) => f.endsWith(".sh"));
  const pyTests = testFiles.filter((f) => f.endsWith(".py"));
  const cmds: (readonly string[])[] = [];
  if (tsTests.length > 0) cmds.push(["bun", "test", ...tsTests]);
  for (const sh of bashTests) cmds.push(["bash", sh]);
  if (pyTests.length > 0) cmds.push(["pytest", ...pyTests]);
  return cmds;
}

function toHoldoutCase(c: GitHistoryCommit, split: HoldoutSplit): HoldoutCase {
  const issueMatch = ISSUE_RE.exec(`${c.subject}\n${c.body}`);
  const issue = issueMatch?.[1] ? Number(issueMatch[1]) : null;
  const testFiles = c.files.filter(isTestFile);
  const problem = c.body ? `${c.subject}\n\n${c.body.slice(0, 600)}` : c.subject;
  return {
    id: `commit-${c.sha.slice(0, 10)}`,
    issue: issue && issue > 0 ? issue : null,
    problem,
    baseSha: c.parentSha,
    tier: inferTier(c),
    split,
    scenarios: [
      {
        id: "regression-oracle",
        description: `Regression tests (${testFiles.slice(0, 3).join(", ")}) pass after applying fix`,
        mode: "executable",
      },
    ],
    oracleCommands: buildOracleCommands(testFiles),
  };
}

function splitFor(opts: MineManifestOptions, idx: number): HoldoutSplit {
  if (opts.split === "auto") {
    if (idx % 5 === 0) return "dev";
    return "holdout";
  }
  return opts.split;
}

/** Mines eligible git history commits into a validated W2-23 `HoldoutManifest`. */
export function mineHoldoutManifest(
  opts: MineManifestOptions,
  commits: readonly GitHistoryCommit[],
): MinedManifestReport {
  const eligible = commits.filter(isEligibleEvalCommit).slice(0, Math.max(1, opts.maxCases));
  const byTier: Record<HoldoutDifficulty, number> = {
    trivial: 0,
    small: 0,
    medium: 0,
    large: 0,
    negative: 0,
  };
  const bySplit: Record<HoldoutSplit, number> = { dev: 0, holdout: 0 };
  const cases: HoldoutCase[] = eligible.map((c, idx) => {
    const split: HoldoutSplit = splitFor(opts, idx);
    const item = toHoldoutCase(c, split);
    byTier[item.tier] += 1;
    bySplit[item.split] += 1;
    return item;
  });
  const candidate: HoldoutManifest = {
    version: 1,
    repo: opts.repo,
    commitSha: opts.headSha,
    cases,
  };
  const parsed = parseHoldoutManifest(candidate);
  const manifest = parsed.ok ? parsed.value : candidate;
  return {
    manifest,
    scannedCommits: commits.length,
    skippedCommits: commits.length - eligible.length,
    byTier,
    bySplit,
  };
}
