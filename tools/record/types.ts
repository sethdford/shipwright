/**
 * The merge record (ADR-0056): what happened to every issue the CI pipeline tried on this repository.
 * Everything here comes from what GitHub shows in public, so anyone can check a line of the record.
 */
import type { MergeHistory } from "../../src/contexts/delivery";

export interface RawRun {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RawComment {
  readonly at: string;
  readonly body: string;
}

export interface RawPr {
  readonly number: number;
  readonly state: string;
  readonly mergedAt: string | null;
  /** The commit on the base branch; null before the merge. */
  readonly mergeSha: string | null;
  readonly labels: readonly string[];
  /** The name each commit was written under. */
  readonly commitAuthors: readonly string[];
  readonly botComments: readonly RawComment[];
}

export interface SplitPiece {
  readonly parent: number;
  readonly index: number;
  readonly of: number;
}

export interface RawIssue {
  readonly number: number;
  readonly title: string;
  readonly open: boolean;
  /** The labels it has now. */
  readonly labels: readonly string[];
  /** Set on a small issue that is one piece of a big one. */
  readonly piece: SplitPiece | null;
  readonly labelled: readonly { readonly label: string; readonly at: string }[];
  /** Comments by github-actions[bot] only: a marker typed by anyone else is not evidence (ADR-0007). */
  readonly botComments: readonly RawComment[];
  readonly runs: readonly RawRun[];
  readonly prs: readonly RawPr[];
}

/** The `pipeline.completed` (or, without an outcome, `pipeline.waiting`) line a run leaves in the shared event log (ADR-0055). */
export interface RunEvent {
  readonly gh_run_id?: string;
  readonly outcome?: string;
  readonly failed_stage?: string;
  readonly reason?: string;
  readonly cost_usd?: number;
}

export type Outcome =
  /** The run merged its own PR, and no person wrote, merged or restarted anything. */
  | "merged_alone"
  /** The run merged its own PR, but a person had restarted the pipeline after an earlier stop. */
  | "merged_after_restart"
  /** The pipeline opened the PR; a person merged it. */
  | "merged_by_person"
  /** The PR is open and waits. */
  | "pr_open"
  /** Triage turned the issue down. */
  | "declined"
  /** It stopped, and no PR of the pipeline was merged or is open. */
  | "stopped"
  /** A run is still going: not in any rate yet. */
  | "running";

/** `harder` issues are kept apart, but only when the label was there before the first run. */
export type Group = "main" | "harder";

export interface IssueRecord {
  readonly issue: number;
  readonly title: string;
  readonly group: Group;
  /** Part of the fresh set, which is also shown on its own. */
  readonly fresh: boolean;
  readonly outcome: Outcome;
  /** Why it did not merge with no help. Empty for `merged_alone` and `running`. */
  readonly why: string;
  readonly pr: number | null;
  readonly firstRunAt: string;
  readonly runIds: readonly number[];
  readonly handRestarts: number;
  readonly runMinutes: number;
  /** Cost at API prices over all runs; null when a run did not record it. */
  readonly costUsd: number | null;
  /** The small issues it was worked off as, when it was split. */
  readonly pieces?: readonly number[];
}

/** What became of the merges that no person made, as far as they can be judged by now (ADR-0108). */
export interface AfterTally {
  readonly merged: number;
  /** Old enough to say something, or already known to be bad. */
  readonly judged: number;
  readonly bad: number;
  /** The highest true share of bad ones that this still allows, with 95% confidence. */
  readonly atMostPercent: number | null;
  /** Merges whose 28 days are over. */
  readonly followedToTheEnd: number;
  readonly days: number;
}

/** A kind of change, and whether it may merge without a person now. */
export interface KindRight {
  readonly kind: string;
  readonly right: string;
}

export interface Tally {
  /** Issues with a finished result. Issues still running are not in here. */
  readonly tried: number;
  readonly mergedAlone: number;
  readonly mergedAfterRestart: number;
  readonly mergedByPerson: number;
  readonly prOpen: number;
  readonly declined: number;
  readonly stopped: number;
  /** Share of `tried` that merged alone, in percent, and its 95% interval; null with nothing tried. */
  readonly ratePercent: number | null;
  readonly intervalPercent: readonly [number, number] | null;
}

/** `record.after` is missing in a file from before ADR-0108. */
export interface MergeRecord {
  readonly schema: 1;
  readonly repo: string;
  readonly since: string;
  readonly generatedAt: string;
  readonly running: number;
  readonly all: Tally;
  readonly last30Days: Tally;
  readonly last7Days: Tally;
  /** The `harder` group, never mixed into the tallies above. */
  readonly harder: Tally;
  /** The fresh set: picked before any of its runs. Its issues are in `all` too. */
  readonly fresh: Tally;
  /** Why the rest of `all` did not merge with no help, most frequent first. */
  readonly reasons: readonly { readonly why: string; readonly issues: readonly number[] }[];
  readonly issues: readonly IssueRecord[];
  readonly after?: MergeHistory;
  readonly unattended?: AfterTally;
  readonly rights?: readonly KindRight[];
}
