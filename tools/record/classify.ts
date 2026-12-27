/** Turns what GitHub shows about one issue into one line of the merge record. Pure. */
import type { Group, IssueRecord, Outcome, RawIssue, RawPr, RawRun, RunEvent } from "./types";

export const HARDER_LABEL = "record:harder";
export const FRESH_LABEL = "record:fresh";
/** Names the pipeline commits under. Any other name on a PR means a person (or their agent) helped. */
const PIPELINE_AUTHORS = new Set(["shipwright[bot]", "shipwright-pipeline"]);
/** Dispatcher and auto-retry post their marker just before they start the run. */
const MARKER_LEAD_MS = 5 * 60_000;

const RESTARTED = "A person restarted the pipeline after it stopped";

export type Events = ReadonlyMap<string, RunEvent>;

const ms = (iso: string): number => Date.parse(iso);
const within = (at: string, run: RawRun): boolean =>
  ms(at) >= ms(run.createdAt) && ms(at) <= ms(run.updatedAt);

const said = (issue: RawIssue, run: RawRun, text: string): boolean =>
  issue.botComments.some((c) => within(c.at, run) && c.body.includes(text));

const agentStarted = (issue: RawIssue, run: RawRun): boolean =>
  issue.botComments.some((c) => c.body.includes(`SHIPWRIGHT-RUN-ID: ${run.id} `));

const wasDeclined = (issue: RawIssue, run: RawRun): boolean =>
  said(issue, run, "Shipwright Triage — Issue Declined");

/** A run that found its issue closed ends green without starting anything: not a try. */
const isTry = (issue: RawIssue, run: RawRun): boolean =>
  run.conclusion !== "success" || agentStarted(issue, run) || wasDeclined(issue, run);

function startedByMachine(issue: RawIssue, run: RawRun): boolean {
  return issue.botComments.some((c) => {
    const lead = ms(run.createdAt) - ms(c.at);
    if (lead < 0 || lead > MARKER_LEAD_MS) return false;
    return /SHIPWRIGHT-(?:DISPATCHED|RETRY):/.test(c.body);
  });
}

/** The run says it merged, and GitHub shows the PR merged while that run was going. */
function mergedByRun(issue: RawIssue, pr: RawPr, events: Events): RawRun | undefined {
  const { mergedAt } = pr;
  if (!mergedAt) return undefined;
  return issue.runs.find((run) => {
    if (!within(mergedAt, run)) return false;
    const event = events.get(String(run.id));
    return event
      ? event.outcome === "merged"
      : said(issue, run, "SHIPWRIGHT-STAGE: merge:complete");
  });
}

const RULE_REASONS: readonly (readonly [RegExp, string])[] = [
  [/no mutation score/i, "The merge rule had no mutation score to go by"],
  [/mutation.*score/i, "The mutation score was too low for the merge rule"],
  [/receipt is for an earlier commit/i, "The PR changed after its review (a fix round)"],
  [/high-risk|risk/i, "The change touches a high-risk file"],
  [/lines|files/i, "The change is over the size limit"],
];

/** The first reason on the PR's "Waiting for a person to merge" comment, in plain words. */
function waitReason(pr: RawPr): string {
  const comment = pr.botComments.filter((c) => c.body.includes("Waiting for a person")).at(-1);
  const line = comment?.body.split("\n").find((l) => l.startsWith("- "));
  if (!line) return "";
  return RULE_REASONS.find(([re]) => re.test(line))?.[1] ?? line.slice(2, 160);
}

function resultStage(issue: RawIssue, run: RawRun): string {
  const marker = new RegExp(`SHIPWRIGHT-RESULT: \\d+:([a-z_]*):${run.id} `);
  for (const c of issue.botComments) {
    const stage = marker.exec(c.body)?.[1];
    if (stage) return stage;
  }
  return "";
}

/** Stage names that say little to a reader who doesn't know the pipeline. */
const STAGE_NOTES: Readonly<Record<string, string>> = {
  intake: " (reading the issue, making the branch)",
  pr: " (opening the pull request)",
  steward: " (getting the pull request's checks green)",
  test_first: " (writing the acceptance tests)",
};

/** Why the last run ended without a merge. */
function stopReason(issue: RawIssue, run: RawRun, events: Events): string {
  const event = events.get(String(run.id));
  if (event?.outcome === "infra_blocked") return "The model account or the network stopped the run";
  if (said(issue, run, ":budget-wait:")) return "The run spent its budget and waited for a person";
  const stage = event?.failed_stage || resultStage(issue, run);
  if (stage)
    return `The run stopped at the ${stage.replaceAll("_", " ")} stage${STAGE_NOTES[stage] ?? ""}`;
  if (run.conclusion === "cancelled") return "The run was cancelled or ran out of time";
  if (!agentStarted(issue, run)) return "The run failed before an agent started";
  return "The run failed without naming a stage";
}

interface Verdict {
  readonly outcome: Outcome;
  readonly why: string;
  readonly pr: number | null;
}

function mergedVerdict(
  issue: RawIssue,
  pr: RawPr,
  tries: readonly RawRun[],
  restarts: number,
  events: Events,
): Verdict {
  const helped = pr.commitAuthors.some((name) => !PIPELINE_AUTHORS.has(name));
  if (mergedByRun(issue, pr, events) && !helped)
    return restarts === 0
      ? { outcome: "merged_alone", why: "", pr: pr.number }
      : { outcome: "merged_after_restart", why: RESTARTED, pr: pr.number };
  const why = waitReason(pr) || stopReason(issue, tries.at(-1) as RawRun, events);
  return { outcome: "merged_by_person", why, pr: pr.number };
}

function verdict(
  issue: RawIssue,
  tries: readonly RawRun[],
  restarts: number,
  events: Events,
): Verdict {
  const last = tries.at(-1) as RawRun;
  const merged = issue.prs.find((pr) => pr.mergedAt);
  if (merged) return mergedVerdict(issue, merged, tries, restarts, events);
  if (tries.some((run) => run.status !== "completed"))
    return { outcome: "running", why: "", pr: null };
  const open = issue.prs.find((pr) => pr.state === "open");
  if (open) {
    const why = waitReason(open) || stopReason(issue, last, events);
    return { outcome: "pr_open", why, pr: open.number };
  }
  if (wasDeclined(issue, last))
    return { outcome: "declined", why: "Triage turned the issue down", pr: null };
  return { outcome: "stopped", why: stopReason(issue, last, events), pr: null };
}

/** Read from the issue's history, so taking a label off later changes nothing. */
const labelledBefore = (issue: RawIssue, label: string, firstRunAt: string): boolean =>
  issue.labelled.some((l) => l.label === label && ms(l.at) < ms(firstRunAt));

export function membership(
  issue: RawIssue,
  firstRunAt: string,
): { readonly group: Group; readonly fresh: boolean } {
  return {
    group: labelledBefore(issue, HARDER_LABEL, firstRunAt) ? "harder" : "main",
    fresh: labelledBefore(issue, FRESH_LABEL, firstRunAt),
  };
}

function totalCost(tries: readonly RawRun[], events: Events): number | null {
  let sum = 0;
  for (const run of tries) {
    const cost = events.get(String(run.id))?.cost_usd;
    if (cost === undefined) return null;
    sum += cost;
  }
  return Math.round(sum * 100) / 100;
}

/** One line of the record, or null when no run of this issue was a try. */
export function classifyIssue(issue: RawIssue, events: Events): IssueRecord | null {
  const tries = issue.runs
    .filter((run) => isTry(issue, run))
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
  const first = tries[0];
  if (!first) return null;
  // Who started the first run does not matter: someone always picks the issue. Later ones do.
  const handRestarts = tries.slice(1).filter((run) => !startedByMachine(issue, run)).length;
  const minutes = tries.reduce((sum, r) => sum + (ms(r.updatedAt) - ms(r.createdAt)) / 60_000, 0);
  return {
    issue: issue.number,
    title: issue.title,
    ...membership(issue, first.createdAt),
    ...verdict(issue, tries, handRestarts, events),
    firstRunAt: first.createdAt,
    runIds: tries.map((run) => run.id),
    handRestarts,
    runMinutes: Math.round(minutes),
    costUsd: totalCost(tries, events),
  };
}
