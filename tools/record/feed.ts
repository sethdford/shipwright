/**
 * Which queued issue the pipeline should try next (ADR-0056). Prints one issue number, or nothing.
 * Only reads: shipwright-feed.yml puts the label on, and the dispatcher's own gates still decide.
 *
 *   bun tools/record/feed.ts --repo owner/name [--events events.jsonl] [--only label]
 *
 * `--only` leaves out queued issues without that label.
 */
import { readFileSync } from "node:fs";
import { allPages, ghGet } from "./collect";
import { readFlags } from "./flags";

export const QUEUE_LABEL = "record:queue";
const PAUSE_MS = 24 * 3_600_000;

export interface FeedView {
  /** Open issues with the queue label. */
  readonly queued: readonly number[];
  /** Pipeline runs that are not finished. */
  readonly activeRuns: number;
  /** Open `shipwright` issues the dispatcher has yet to start. */
  readonly waitingToStart: number;
  /** When the model account last stopped a run, or null. */
  readonly lastBlockedMs: number | null;
  readonly nowMs: number;
}

export interface FeedChoice {
  readonly issue: number | null;
  readonly why: string;
}

/** Oldest first and never by hand, so nobody picks the issues that look easy today. */
export function chooseNext(view: FeedView): FeedChoice {
  if (view.activeRuns > 0) return { issue: null, why: "a pipeline run is going" };
  if (view.waitingToStart > 0) return { issue: null, why: "an issue already waits to start" };
  if (view.lastBlockedMs !== null && view.nowMs - view.lastBlockedMs < PAUSE_MS)
    return { issue: null, why: "the model account stopped a run less than 24 h ago" };
  const issue = [...view.queued].sort((a, b) => a - b)[0];
  if (issue === undefined) return { issue: null, why: "the queue is empty" };
  return { issue, why: `oldest of ${view.queued.length} queued` };
}

interface Labelled {
  readonly labels?: readonly { readonly name?: string }[];
}

export function withLabel<T extends Labelled>(issues: readonly T[], label?: string): T[] {
  return issues.filter((i) => !label || i.labels?.some((l) => l.name === label));
}

/** GitHub lists pull requests as issues too, to a token that may read them. */
export function onlyIssues<T extends { readonly pull_request?: unknown }>(list: readonly T[]): T[] {
  return list.filter((i) => !i.pull_request);
}

export function lastBlocked(jsonl: string): number | null {
  let last: number | null = null;
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"infra_blocked"')) continue;
    try {
      const at = Number(JSON.parse(line).ts_epoch) * 1000;
      if (at > (last ?? 0)) last = at;
    } catch {
      // A broken line says nothing; the dispatcher's breaker still guards the start.
    }
  }
  return last;
}

async function main(): Promise<void> {
  const { repo, events, only } = readFlags(process.argv.slice(2), ["repo", "events", "only"]);
  if (!repo) throw new Error("--repo owner/name is required");
  const open = async (label: string) =>
    onlyIssues(
      await allPages(ghGet, `repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}`),
    );
  const runs = `repos/${repo}/actions/workflows/shipwright-pipeline.yml/runs`;
  const [queued, started, ...active] = await Promise.all([
    open(QUEUE_LABEL),
    open("shipwright"),
    ...["queued", "in_progress", "waiting"].map((s) => ghGet(`${runs}?status=${s}&per_page=1`)),
  ]);
  const comments = await Promise.all(
    started.map((i) => allPages(ghGet, `repos/${repo}/issues/${i.number}/comments`)),
  );
  const waiting = comments.filter(
    (list) => !list.some((c) => /SHIPWRIGHT-(?:DISPATCHED|RUN-ID):/.test(String(c.body))),
  );
  const choice = chooseNext({
    queued: withLabel(queued, only).map((i) => Number(i.number)),
    activeRuns: active.reduce((sum, r) => sum + Number(r.total_count), 0),
    waitingToStart: waiting.length,
    lastBlockedMs: events ? lastBlocked(readFileSync(events, "utf8")) : null,
    nowMs: Date.now(),
  });
  console.error(choice.issue ? `next: #${choice.issue} (${choice.why})` : `nothing: ${choice.why}`);
  if (choice.issue) console.log(choice.issue);
}

if (import.meta.main) await main();
