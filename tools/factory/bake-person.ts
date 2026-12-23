import { type JournalEntry, readJournal } from "./evidence";
import type { World } from "./world";

/** With fewer open pull requests the daemon never stops (`DEFAULT_FLOW_POLICY`). */
const REVIEW_LIMIT = 5;

/** A pull request that is still open although nothing works on its issue any more. */
export interface WaitingPull {
  readonly pull: number;
  readonly issue: number;
  readonly failed: boolean;
}

interface OpenPull {
  readonly number: number;
  readonly body: string;
}
interface OpenIssue {
  readonly number: number;
  readonly labels: readonly string[];
}

/** The pull requests that only a person can move, oldest first. */
export function waitingPulls(
  pulls: readonly OpenPull[],
  issues: readonly OpenIssue[],
): readonly WaitingPull[] {
  return pulls.flatMap(({ number, body }) => {
    const issue = issues.find((i) => new RegExp(`#${i.number}\\b`).test(body));
    if (!issue || issue.labels.some((l) => l === "shipwright" || l === "in-progress")) return [];
    const failed = issue.labels.includes("pipeline/failed");
    return [{ pull: number, issue: issue.number, failed }];
  });
}

/** Whether the last thing the daemon said about new issues is that the review limit stops them. */
export function asksForReviews(journal: readonly JournalEntry[]): boolean {
  const last = journal.findLast((e) => e.type === "daemon.held" || e.type === "daemon.freed");
  return last?.type === "daemon.held" && last.data.gate === "review_wip";
}

export interface PersonActs {
  /** Pull requests. */
  readonly merged: readonly number[];
  readonly closed: readonly number[];
  /** Issues that start over, as the daemon's comment offers: their pull request did not merge. */
  readonly restarted: readonly number[];
}

/**
 * Once the daemon says that it stands still because of the reviews, a person clears the list:
 * a pull request whose issue failed is closed, any other is merged, and one that cannot be merged
 * is closed and its issue gets the label again.
 */
export async function personClears(world: World): Promise<PersonActs | null> {
  const { store } = world.github;
  const open = store.listPulls("open");
  if (open.length < REVIEW_LIMIT || !asksForReviews(readJournal(world.state))) return null;
  const waiting = waitingPulls(open, store.listIssues({ state: "open" }));
  if (waiting.length === 0) return null;
  const acts = { merged: [] as number[], closed: [] as number[], restarted: [] as number[] };
  for (const { pull, issue, failed } of waiting) {
    const merge = ["gh", "pr", "merge", String(pull), "--squash", "--delete-branch"];
    if (!failed && (await world.command(merge, world.work).exited) === 0) {
      acts.merged.push(pull);
      continue;
    }
    store.closePull(pull);
    if (failed) {
      acts.closed.push(pull);
    } else {
      store.addIssueLabel(issue, "shipwright");
      acts.restarted.push(issue);
    }
  }
  return acts;
}
