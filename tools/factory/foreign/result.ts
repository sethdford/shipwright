import type { JournalEntry } from "../evidence";

export type Outcome = "correct_pr" | "wrong_pr" | "no_pr" | "infra_blocked";

/** One try, in the shape that the merge record reads. */
export interface Try {
  readonly repo: string;
  readonly issue_url: string;
  readonly started_at: string;
  readonly outcome: Outcome;
  readonly reason: string;
  readonly minutes: number;
  readonly cost_usd: number;
}

interface Facts {
  /** Whether the run came to an end by itself. */
  readonly ended: boolean;
  readonly pull: boolean;
  /** What the hidden tests said, or why they could not run; null when they pass. */
  readonly wrong: string | null;
  readonly journal: readonly JournalEntry[];
  readonly logs: string;
}

/** The account or the network stopped the run: that says nothing about the work. */
const BLOCKED = /The model refused this account|hit your [\w -]{0,30}limit/;

function reasonOf({ ended, pull, wrong, journal }: Facts): string {
  if (pull) return wrong === null ? "the hidden tests pass" : "the hidden tests fail";
  if (!ended) return "the run did not end in time";
  const failed = journal.findLast((e) => e.type === "stage.failed")?.data;
  const said =
    String(failed?.error ?? "no pull request")
      .trim()
      .split("\n")[0] ?? "";
  return failed ? `${failed.stage}: ${said.slice(0, 200)}` : said;
}

export function outcomeOf(f: Facts): Pick<Try, "outcome" | "reason" | "cost_usd"> {
  const spent = f.journal
    .filter((e) => e.type === "cost.record")
    .reduce((sum, e) => sum + Number(e.data.costUsd ?? 0), 0);
  const cost_usd = Math.round(spent * 100) / 100;
  if (f.pull) {
    return { outcome: f.wrong === null ? "correct_pr" : "wrong_pr", reason: reasonOf(f), cost_usd };
  }
  const outcome = BLOCKED.test(f.logs) ? "infra_blocked" : "no_pr";
  return { outcome, reason: reasonOf(f), cost_usd };
}

/** Where this try can be read: the CI run, when there is one. */
function evidence(env: Readonly<Record<string, string | undefined>>): string | null {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = env;
  if (!GITHUB_RUN_ID) return null;
  return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
}

export const tryLine = (t: Try, env = process.env): string =>
  JSON.stringify({ ...t, evidence_url: evidence(env) });
