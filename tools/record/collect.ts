/** Reads the raw material of the merge record from GitHub, read-only, through `gh api`. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RawComment, RawIssue, RawPr, RawRun, RunEvent, SplitPiece } from "./types";

const exec = promisify(execFile);
const BOT = "github-actions[bot]";
const PER_PAGE = 100;
const ISSUES_AT_ONCE = 4;
const PIECE_LABEL = "split:piece";
const PIECE = /<!-- shipwright-piece: parent=(\d{1,9}) index=(\d{1,2}) of=(\d{1,2}) -->/;

// biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON; each field used is read below
type Json = any;
export type GitHubGet = (path: string) => Promise<Json>;

/** What `gh` prints when GitHub is too busy to answer now. Any other failure is final. */
const BUSY = /HTTP (429|5\d\d)/;
const WAITS_MS = [5_000, 20_000, 60_000] as const;

/** Asks again when GitHub was busy, a few times. After that the read fails, and so does the count. */
export function patiently(
  get: GitHubGet,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): GitHubGet {
  return async (path) => {
    for (const ms of WAITS_MS) {
      try {
        return await get(path);
      } catch (e) {
        if (!BUSY.test(String(e))) throw e;
        await sleep(ms);
      }
    }
    return get(path);
  };
}

export const ghGet: GitHubGet = patiently(async (path) => {
  const { stdout } = await exec("gh", ["api", path], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
});

/** Every page of a list. A failed page throws: a short record would look like a better one. */
export async function allPages(get: GitHubGet, path: string, key?: string): Promise<Json[]> {
  const items: Json[] = [];
  for (let page = 1; ; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const body = await get(`${path}${sep}per_page=${PER_PAGE}&page=${page}`);
    const list = key ? body?.[key] : body;
    if (!Array.isArray(list)) throw new Error(`GitHub sent no list for ${path}`);
    items.push(...list);
    if (list.length < PER_PAGE) return items;
  }
}

export const botComments = (list: readonly Json[]): RawComment[] =>
  list
    .filter((c) => c.user?.login === BOT && c.user?.type === "Bot" && typeof c.body === "string")
    .map((c) => ({ at: c.created_at, body: c.body }));

async function readPr(get: GitHubGet, repo: string, number: number): Promise<RawPr> {
  const [pr, commits, comments] = await Promise.all([
    get(`repos/${repo}/pulls/${number}`),
    allPages(get, `repos/${repo}/pulls/${number}/commits`),
    allPages(get, `repos/${repo}/issues/${number}/comments`),
  ]);
  return {
    number,
    state: pr.state,
    mergedAt: pr.merged_at,
    mergeSha: pr.merged_at ? pr.merge_commit_sha : null,
    labels: (pr.labels ?? []).map((l: Json) => String(l.name)),
    commitAuthors: [...new Set(commits.map((c) => String(c.commit?.author?.name)))],
    botComments: botComments(comments),
  };
}

/** A PR is the pipeline's own when the pipeline wrote its first commit. */
const isPipelinePr = (pr: RawPr): boolean => (pr.commitAuthors[0] ?? "").startsWith("shipwright");

/** Only the label makes a piece: anybody can type the marker. */
function pieceOf(labels: readonly string[], body: unknown): SplitPiece | null {
  const found = labels.includes(PIECE_LABEL) ? PIECE.exec(String(body)) : null;
  if (!found) return null;
  return { parent: Number(found[1]), index: Number(found[2]), of: Number(found[3]) };
}

async function readIssue(
  get: GitHubGet,
  repo: string,
  number: number,
  runs: readonly RawRun[],
): Promise<RawIssue> {
  const base = `repos/${repo}/issues/${number}`;
  const [issue, comments, timeline] = await Promise.all([
    get(base),
    allPages(get, `${base}/comments`),
    allPages(get, `${base}/timeline`),
  ]);
  const linked = timeline
    .filter((e) => e.event === "cross-referenced" && e.source?.issue?.pull_request)
    .filter((e) => e.source.issue.repository?.full_name === repo)
    .map((e) => Number(e.source.issue.number));
  const prs = await Promise.all([...new Set(linked)].map((n) => readPr(get, repo, n)));
  const labels: string[] = (issue.labels ?? []).map((l: Json) => String(l.name));
  return {
    number,
    title: issue.title,
    open: issue.state === "open",
    labels,
    piece: pieceOf(labels, issue.body),
    labelled: timeline
      .filter((e) => e.event === "labeled")
      .map((e) => ({ label: String(e.label?.name), at: e.created_at })),
    botComments: botComments(comments),
    runs,
    prs: prs.filter(isPipelinePr),
  };
}

/** Pipeline runs since `since`, by issue number (the workflow puts it in the run's title). */
async function runsByIssue(
  get: GitHubGet,
  repo: string,
  since: string,
): Promise<Map<number, RawRun[]>> {
  const path = `repos/${repo}/actions/workflows/shipwright-pipeline.yml/runs?created=%3E%3D${since}`;
  const byIssue = new Map<number, RawRun[]>();
  for (const r of await allPages(get, path, "workflow_runs")) {
    const issue = Number(/#(\d+)$/.exec(r.display_title)?.[1]);
    if (!issue) continue;
    const run: RawRun = {
      id: r.id,
      status: r.status,
      conclusion: r.conclusion,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
    byIssue.set(issue, [...(byIssue.get(issue) ?? []), run]);
  }
  return byIssue;
}

type Todo = readonly (readonly [number, readonly RawRun[]])[];

/** A few at a time: GitHub answers a burst of reads with a rate limit. */
async function readAll(get: GitHubGet, repo: string, list: Todo): Promise<RawIssue[]> {
  const todo = [...list];
  const issues: RawIssue[] = [];
  while (todo.length > 0) {
    const batch = todo.splice(0, ISSUES_AT_ONCE);
    issues.push(...(await Promise.all(batch.map(([n, runs]) => readIssue(get, repo, n, runs)))));
  }
  return issues;
}

/** Every issue with a pipeline run, and the big issue behind each piece, which may have no run. */
export async function collectIssues(
  get: GitHubGet,
  repo: string,
  since: string,
): Promise<RawIssue[]> {
  const runs = await runsByIssue(get, repo, since);
  const issues = await readAll(get, repo, [...runs]);
  const parents = new Set(issues.flatMap((i) => (i.piece ? [i.piece.parent] : [])));
  const unread = [...parents].filter((n) => !runs.has(n));
  return [
    ...issues,
    ...(await readAll(
      get,
      repo,
      unread.map((n) => [n, []] as const),
    )),
  ];
}

/** The events that end or pause a run, by GitHub run id. A broken line is skipped, as every reader of the log does. */
export function parseRunEvents(jsonl: string): Map<string, RunEvent> {
  const events = new Map<string, RunEvent>();
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"gh_run_id"')) continue;
    try {
      const event = JSON.parse(line) as RunEvent & { type?: string };
      const id = String(event.gh_run_id);
      // A run that waits for a person says only what it cost.
      const waits = event.type === "pipeline.waiting" && !events.has(id);
      if (event.type === "pipeline.completed" || waits) events.set(id, event);
    } catch {
      // Not JSON: a run that died mid-write. The run still counts, from GitHub's own data.
    }
  }
  return events;
}
