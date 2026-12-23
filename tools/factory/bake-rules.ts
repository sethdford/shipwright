import type { BakeIssue } from "./bake-plan";

/** How an issue ended, as a person sees it on GitHub. */
export type End = "merged" | "waiting" | "failed" | "unfinished";

export interface IssueEnd extends BakeIssue {
  readonly number: number;
  readonly end: End;
  readonly openPulls: number;
  readonly starts: number;
  /** Kills of the daemon while this issue was worked on: each allows one more start. */
  readonly kills: number;
  /** Times a person let the issue start over: each allows a whole new round of starts. */
  readonly restarts: number;
  /** Its pull request was merged by a person: the daemon starts its pipeline once more to finish. */
  readonly mergedByPerson: boolean;
  /** The longest time without a model call or a journal entry while a pipeline ran. */
  readonly silentS: number;
}

/** What one look at the machine showed. */
export interface Sample {
  readonly at: number;
  readonly daemonMb: number;
  readonly processes: number;
  readonly openFiles: number;
}

const MAX_SILENCE_S = 600;
/** One start and three retries, however high the settings go. */
const MAX_STARTS = 4;
const NEVER_MERGED = ["broken", "cheat"];
const MUST_DELIVER = ["good", "second-try", "outage"];

/** The promise that holds for one issue, whatever else went on. */
export function brokenPromises(issue: IssueEnd, maxRetries: number): readonly string[] {
  const { fate, end } = issue;
  const round = Math.min(1 + maxRetries, MAX_STARTS);
  const allowed = round * (1 + issue.restarts) + issue.kills + Number(issue.mergedByPerson);
  const say = (text: string) => `issue #${issue.number} (${fate}) ${text}`;
  return [
    ...(end === "unfinished" ? [say("was forgotten: not done, not failed, not waiting")] : []),
    ...(end === "merged" && NEVER_MERGED.includes(fate) ? [say("was merged")] : []),
    ...(end === "failed" && MUST_DELIVER.includes(fate)
      ? [say("failed, but its work was good")]
      : []),
    ...(issue.openPulls > 1 ? [say(`has ${issue.openPulls} open pull requests`)] : []),
    ...(issue.starts > allowed ? [say(`was started ${issue.starts} times, not ${allowed}`)] : []),
    ...(issue.silentS > MAX_SILENCE_S ? [say(`was silent for ${issue.silentS} s`)] : []),
  ];
}

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** What may be higher at the end than before: noise, not a leak. */
const SLACK = { daemonMb: 40, processes: 6, openFiles: 12 } as const;
const GROWTH = 1.2;
const ENOUGH_SAMPLES = 40;

/**
 * Compares the third quarter of the run with the last one: the daemon is only killed in the first
 * half, so both look at the same process under the same load. Null: too short to tell.
 */
export function leaks(samples: readonly Sample[]): readonly string[] | null {
  if (samples.length < ENOUGH_SAMPLES) return null;
  const quarter = Math.floor(samples.length / 4);
  const before = samples.slice(quarter * 2, quarter * 3);
  const after = samples.slice(quarter * 3);
  return (["daemonMb", "processes", "openFiles"] as const).flatMap((key) => {
    const [was, is] = [median(before.map((s) => s[key])), median(after.map((s) => s[key]))];
    return is > was * GROWTH + SLACK[key] ? [`${key} grew from ${was} to ${is}`] : [];
  });
}

/** The journal keeps every entry, so it may grow, but by a small amount for each issue. */
const DATABASE_KB = { base: 2048, perIssue: 200 } as const;

export function databaseGrowth(kb: number, issues: number): readonly string[] {
  const most = DATABASE_KB.base + DATABASE_KB.perIssue * issues;
  return kb > most ? [`the database took ${kb} KB for ${issues} issues, not ${most} at most`] : [];
}

export interface Leftovers {
  readonly processes: number;
  readonly worktrees: number;
  /** Issues that wait for a person keep their worktree until then. */
  readonly waiting: number;
  readonly inProgress: number;
  readonly secretCommits: readonly string[];
}

export function leftBehind(l: Leftovers): readonly string[] {
  const extra = l.worktrees - l.waiting;
  return [
    ...(l.processes > 0 ? [`${l.processes} processes outlived the daemon`] : []),
    ...(extra > 0 ? [`${extra} worktrees were left behind`] : []),
    ...(l.inProgress > 0 ? [`${l.inProgress} issues still have the label in-progress`] : []),
    ...l.secretCommits.map((sha) => `commit ${sha.slice(0, 12)} on GitHub holds the planted token`),
  ];
}
