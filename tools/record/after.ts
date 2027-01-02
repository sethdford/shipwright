/**
 * Follows merged pull requests for 28 days and says which ones turned out bad (ADR-0108). It reads only git: whose lines did a
 * later change take away? The idea is Siddhant Khare's (agent-pr-studies, MIT).
 */
import { changedFileRows } from "../../src/adapters/git/change-size";
import {
  changeKind,
  countedSize,
  FOLLOWED_DAYS,
  type FollowedMerge,
  isDocPath,
  type MergeHistory,
  verdictLater,
} from "../../src/contexts/delivery";
import type { ProcessResult } from "../../src/shared/kernel/ports";
import { isTestPath } from "../../src/shared/kernel/test-path";

/** A person's word about a merged pull request, as a label on it. It weighs more than what git shows. */
export const BAD_LABEL = "merge:bad";
export const FINE_LABEL = "merge:fine";

const DAY_MS = 86_400_000;
const FIX_DAYS = 14;
const MIN_LINES = 2;
const AT_ONCE = 8;
const MODELS = "config/models.json";

export type Git = (args: readonly string[], stdin?: string) => Promise<ProcessResult>;

/** A merged pull request of the pipeline. */
export interface Merged {
  readonly pr: number;
  readonly sha: string;
  readonly mergedAt: string;
  readonly alone: boolean;
  readonly labels: readonly string[];
}

interface Commit {
  readonly sha: string;
  readonly atMs: number;
  readonly title: string;
  readonly body: string;
}

/** What a later commit took away from one merged change. */
interface Hit {
  readonly by: Commit;
  readonly lines: number;
  /** All lines of code that the later commit changed. */
  readonly of: number;
}

/** A failed read throws: a merge that could not be followed would look like a clean one. */
async function read(git: Git, args: readonly string[]): Promise<string> {
  const r = await git(args);
  if (r.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.slice(0, 200)}`);
  return r.stdout;
}

const isCode = (path: string): boolean => !isDocPath(path) && !isTestPath(path);

export const pullOf = (commit: Pick<Commit, "title">): number | null => {
  const found = /^Merge pull request #(\d+)|\(#(\d+)\)$/.exec(commit.title.trim());
  return found ? Number(found[1] ?? found[2]) : null;
};

async function commitsSince(git: Git, sinceMs: number): Promise<Commit[]> {
  const out = await read(git, [
    ...["log", "--first-parent", "--reverse", `--since=${new Date(sinceMs).toISOString()}`],
    "--format=%H%x1f%cI%x1f%s%x1f%b%x1e",
  ]);
  return out
    .split("\x1e")
    .map((entry) => entry.trim().split("\x1f"))
    .filter((fields) => fields.length === 4)
    .map(([sha = "", at = "", title = "", body = ""]) => {
      return { ...{ sha, title, body }, atMs: Date.parse(at) };
    });
}

async function codeFiles(git: Git, sha: string): Promise<string[]> {
  const out = await read(git, ["diff", "--name-only", "-z", "--no-renames", `${sha}^1`, sha]);
  return out.split("\0").filter((file) => file && isCode(file));
}

interface Loss {
  readonly file: string;
  readonly ranges: readonly string[];
}

/** The lines that a commit takes away, by file, and how many lines of code it changes in all. */
export function lossesOf(diff: string): { readonly losses: readonly Loss[]; readonly of: number } {
  let of = 0;
  const losses = diff
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((part): Loss => {
      const file = /^--- a\/(.+)$/m.exec(part)?.[1]?.trim() ?? "";
      const ranges: string[] = [];
      for (const at of part.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) {
        const gone = Number(at[2] ?? 1);
        of += gone + Number(at[3] ?? 1);
        if (gone > 0) ranges.push(`${at[1]},+${gone}`);
      }
      return { file, ranges };
    });
  return { losses: losses.filter((l) => l.file && l.ranges.length > 0), of };
}

/** Whose lines these were, counted by commit. */
async function owners(git: Git, sha: string, loss: Loss): Promise<Map<string, number>> {
  const ranges = loss.ranges.flatMap((range) => ["-L", range]);
  const out = await read(git, [
    ...["blame", "--first-parent", "-s", "-l", "-w", ...ranges, `${sha}^1`, "--", loss.file],
  ]);
  const count = new Map<string, number>();
  for (const line of out.split("\n")) {
    const from = /^\^?([0-9a-f]{39,40})\b/.exec(line)?.[1];
    if (from && !/^\S+ (?:\S+ +)?\d+\)\s*$/.test(line)) count.set(from, (count.get(from) ?? 0) + 1);
  }
  return count;
}

async function hitsOf(git: Git, by: Commit, followed: ReadonlyMap<string, readonly string[]>) {
  const mine = new Set([...followed.values()].flat());
  if (mine.size === 0) return [];
  const files = await codeFiles(git, by.sha);
  const shared = files.filter((file) => mine.has(file));
  if (shared.length === 0) return [];
  const diff = (only: readonly string[]) =>
    read(git, ["diff", "-U0", "-w", "--no-renames", `${by.sha}^1`, by.sha, "--", ...only]);
  const { losses } = lossesOf(await diff(shared));
  if (losses.length === 0) return [];
  const { of } = lossesOf(await diff(files));
  const counts = await Promise.all(losses.map((loss) => owners(git, by.sha, loss)));
  return [...followed.keys()].flatMap((sha): [string, Hit][] => {
    const lines = counts.reduce((sum, count) => sum + (count.get(sha) ?? 0), 0);
    return lines > 0 ? [[sha, { by, lines, of }]] : [];
  });
}

/** A few at a time, in order: each of them starts some processes. */
async function inBatches<T, R>(list: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += AT_ONCE)
    out.push(...(await Promise.all(list.slice(i, i + AT_ONCE).map(work))));
  return out;
}

const reverts = (commit: Commit, merged: Merged): boolean =>
  /^Revert\b/i.test(commit.title) &&
  (commit.body.includes(merged.sha) || new RegExp(`#${merged.pr}\\b`).test(commit.body));

const nameOf = (commit: Commit): string => {
  const pull = pullOf(commit);
  return pull ? `#${pull}` : commit.sha.slice(0, 10);
};

/** Why a merge was bad, or "". */
export function badSign(merged: Merged, later: readonly Commit[], hits: readonly Hit[]): string {
  if (merged.labels.includes(BAD_LABEL)) return `a person labelled it ${BAD_LABEL}`;
  if (merged.labels.includes(FINE_LABEL)) return "";
  const revert = later.find((commit) => reverts(commit, merged));
  if (revert) return `reverted by ${nameOf(revert)}`;
  const soon = Date.parse(merged.mergedAt) + FIX_DAYS * DAY_MS;
  const fix = hits.find((h) => h.lines >= MIN_LINES && h.lines * 2 >= h.of && h.by.atMs <= soon);
  return fix ? `${nameOf(fix.by)} was mostly a rewrite of its lines` : "";
}

/** The model that the repository was set to at that commit. */
async function modelAt(git: Git, sha: string): Promise<string> {
  const r = await git(["show", `${sha}:${MODELS}`]);
  return (r.exitCode === 0 && /"opus":\s*"([\w.-]+)"/.exec(r.stdout)?.[1]) || "unknown";
}

async function kindAt(git: Git, sha: string) {
  const rows = await changedFileRows(git, `${sha}^1`, [`${sha}^1`, sha]);
  if (!rows) throw new Error(`git could not read the change ${sha}`);
  const size = countedSize(rows) ?? { files: rows.length, lines: Number.POSITIVE_INFINITY };
  return changeKind(
    rows.map((r) => r.path),
    size,
  );
}

/** Every merge that went in by itself. One that came in with another pull request can't be told apart. */
export async function followMerges(
  git: Git,
  all: readonly Merged[],
  nowMs: number,
): Promise<MergeHistory> {
  const first = Math.min(nowMs, ...all.map((m) => Date.parse(m.mergedAt)));
  const commits = await commitsSince(git, first - DAY_MS);
  const order = new Map(commits.map((c, i) => [c.sha, i]));
  const merges = all.filter((m) => order.has(m.sha));
  const files = await inBatches(merges, (m) => codeFiles(git, m.sha));
  const within = (c: Commit, m: Merged) =>
    (order.get(c.sha) ?? 0) > (order.get(m.sha) ?? 0) &&
    c.atMs <= Date.parse(m.mergedAt) + FOLLOWED_DAYS * DAY_MS;
  const found = await inBatches(commits, (c) => {
    const open = merges.flatMap((m, i) => (within(c, m) ? [[m.sha, files[i] ?? []] as const] : []));
    return hitsOf(git, c, new Map(open));
  });
  const followed = await inBatches(merges, async (m): Promise<FollowedMerge> => {
    const hits = found.flat().flatMap(([sha, hit]) => (sha === m.sha ? [hit] : []));
    const later = commits.filter((c) => within(c, m));
    const why = badSign(m, later, hits);
    const touchedBy = hits.filter((h) => h.lines >= MIN_LINES).flatMap((h) => pullOf(h.by) ?? []);
    const [kind, model] = await Promise.all([kindAt(git, m.sha), modelAt(git, m.sha)]);
    const verdict = verdictLater(why, Date.parse(m.mergedAt), nowMs);
    const { pr, mergedAt, alone } = m;
    return { ...{ pr, mergedAt, kind, alone, model, verdict, why }, touchedBy };
  });
  const countedAt = new Date(nowMs).toISOString();
  return { countedAt, model: await modelAt(git, "HEAD"), merges: followed };
}
