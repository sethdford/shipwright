/**
 * Which stopped issue to run again because the fault that stopped it is fixed (ADR-0091). Prints
 * `<issue> <run id> <fix>`, or nothing. Only reads: shipwright-retro.yml starts the run, behind the gates.
 *
 *   bun tools/record/restart.ts --repo owner/name [--hold label,label]
 */
import { retroIssueFacts } from "../../src/contexts/learning";
import { allPages, botComments, type GitHubGet, ghGet } from "./collect";
import { onlyIssues } from "./feed";
import { readFlags } from "./flags";
import type { RawComment } from "./types";

/** The mark on an issue that a fix started it again. One start for each fix, whatever comes of it. */
export const restartMark = (fix: number): string => `<!-- SHIPWRIGHT-RESTART: fix=${fix} -->`;
/** After this the kept run is gone, and the issue has often moved on. */
const DAYS = 30;
/** A run that shows one of these was given up on; the fix is the reason to try again. */
const GIVEN_UP = new Set(["shipwright-failed", "shipwright-infra-issue"]);
const RESULT = /<!-- SHIPWRIGHT-RESULT: (\d+):[a-z_]*:(\d+) -->/;

export interface Fault {
  /** The retro issue. */
  readonly fix: number;
  readonly fixedAt: string;
  readonly stopped: readonly number[];
}

export interface StoppedIssue {
  readonly number: number;
  readonly open: boolean;
  readonly labels: readonly string[];
  readonly botComments: readonly RawComment[];
}

export interface Restart {
  readonly issue: number;
  readonly run: number;
  readonly fix: number;
}

/** The run that failed last, when nothing happened on the issue since the fix. */
function lastFailure(issue: StoppedIssue, fixedAt: string): number | null {
  const results = issue.botComments.flatMap((c) => {
    const found = RESULT.exec(c.body);
    return found ? [{ at: c.at, code: Number(found[1]), run: Number(found[2]) }] : [];
  });
  const last = results.at(-1);
  return last && last.code !== 0 && last.at < fixedAt ? last.run : null;
}

export function chooseRestart(
  faults: readonly Fault[],
  issues: ReadonlyMap<number, StoppedIssue>,
  hold: readonly string[],
): Restart | null {
  for (const { fix, fixedAt, stopped } of faults) {
    for (const number of stopped) {
      const issue = issues.get(number);
      if (!issue?.open) continue;
      const held = issue.labels.some(
        (l) => l.startsWith("claimed:") || (hold.includes(l) && !GIVEN_UP.has(l)),
      );
      if (held || issue.botComments.some((c) => c.body.includes(restartMark(fix)))) continue;
      const run = lastFailure(issue, fixedAt);
      if (run !== null) return { issue: number, run, fix };
    }
  }
  return null;
}

async function fixedFaults(get: GitHubGet, repo: string, now: number): Promise<Fault[]> {
  const since = new Date(now - DAYS * 24 * 3_600_000).toISOString();
  const path = `repos/${repo}/issues?state=closed&labels=retro&since=${since}`;
  const list = onlyIssues(await allPages(get, path));
  return list
    .filter((i) => i.state_reason === "completed" && i.closed_at > since)
    .filter((i) => i.user?.login === "github-actions[bot]" && i.user?.type === "Bot")
    .map((i) => ({
      fix: Number(i.number),
      fixedAt: String(i.closed_at),
      stopped: retroIssueFacts(String(i.body))?.issues ?? [],
    }))
    .sort((a, b) => a.fix - b.fix);
}

async function readStopped(get: GitHubGet, repo: string, n: number): Promise<StoppedIssue> {
  const base = `repos/${repo}/issues/${n}`;
  const [issue, comments] = await Promise.all([get(base), allPages(get, `${base}/comments`)]);
  return {
    number: n,
    open: issue.state === "open",
    labels: (issue.labels ?? []).map((l: { name?: string }) => String(l.name).toLowerCase()),
    botComments: botComments(comments),
  };
}

export async function findRestart(
  get: GitHubGet,
  repo: string,
  hold: readonly string[],
  now: number,
): Promise<Restart | null> {
  const faults = await fixedFaults(get, repo, now);
  const numbers = [...new Set(faults.flatMap((f) => f.stopped))];
  const read = await Promise.all(numbers.map((n) => readStopped(get, repo, n)));
  return chooseRestart(faults, new Map(read.map((i) => [i.number, i])), hold);
}

if (import.meta.main) {
  const { repo, hold = "" } = readFlags(process.argv.slice(2), ["repo", "hold"]);
  if (!repo) throw new Error("--repo owner/name is required");
  const next = await findRestart(ghGet, repo, hold.split(",").filter(Boolean), Date.now());
  if (next) console.log(`${next.issue} ${next.run} ${next.fix}`);
  else console.error("nothing: no stopped issue has its fault fixed");
}
