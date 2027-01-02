/** Counts the lines of the merge record and writes them as Markdown. Pure. */
import { afterSection } from "./after-words";
import type { IssueRecord, MergeRecord, Outcome, Tally } from "./types";

const DAY_MS = 86_400_000;
const Z95 = 1.96;

/** Wilson score interval: honest for a handful of tries, where "2 of 19" could be luck. */
export function interval(hits: number, n: number): readonly [number, number] | null {
  if (n === 0) return null;
  const p = hits / n;
  const z2 = Z95 * Z95;
  const mid = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.round(Math.max(0, mid - half) * 100), Math.round(Math.min(1, mid + half) * 100)];
}

export function tally(records: readonly IssueRecord[]): Tally {
  const done = records.filter((r) => r.outcome !== "running");
  const count = (outcome: Outcome) => done.filter((r) => r.outcome === outcome).length;
  const mergedAlone = count("merged_alone");
  return {
    tried: done.length,
    mergedAlone,
    mergedAfterRestart: count("merged_after_restart"),
    mergedByPerson: count("merged_by_person"),
    prOpen: count("pr_open"),
    declined: count("declined"),
    stopped: count("stopped"),
    ratePercent: done.length ? Math.round((mergedAlone / done.length) * 100) : null,
    intervalPercent: interval(mergedAlone, done.length),
  };
}

function reasonsOf(records: readonly IssueRecord[]): MergeRecord["reasons"] {
  const byWhy = new Map<string, number[]>();
  for (const r of records) {
    if (!r.why) continue;
    byWhy.set(r.why, [...(byWhy.get(r.why) ?? []), r.issue]);
  }
  return [...byWhy]
    .map(([why, issues]) => ({ why, issues }))
    .sort((a, b) => b.issues.length - a.issues.length || a.why.localeCompare(b.why));
}

export function buildRecord(
  repo: string,
  since: string,
  nowMs: number,
  lines: readonly IssueRecord[],
): MergeRecord {
  const issues = [...lines].sort((a, b) => Date.parse(b.firstRunAt) - Date.parse(a.firstRunAt));
  const main = issues.filter((r) => r.group === "main");
  const newer = (days: number) =>
    main.filter((r) => Date.parse(r.firstRunAt) >= nowMs - days * DAY_MS);
  return {
    schema: 1,
    repo,
    since,
    generatedAt: new Date(nowMs).toISOString(),
    running: issues.filter((r) => r.outcome === "running").length,
    all: tally(main),
    last30Days: tally(newer(30)),
    last7Days: tally(newer(7)),
    harder: tally(issues.filter((r) => r.group === "harder")),
    fresh: tally(issues.filter((r) => r.fresh)),
    reasons: reasonsOf(main),
    issues,
  };
}

/** The set's issues are in "All" as well: this row only shows them on their own. */
export const FRESH_WORDS = "Fresh set, picked from December 26, 2026";

export const OUTCOME_WORDS: Record<Outcome, string> = {
  merged_alone: "Merged with no help",
  merged_after_restart: "Merged itself after a person restarted it",
  merged_by_person: "Opened a PR; a person merged it",
  pr_open: "Opened a PR; not merged",
  declined: "Turned down at triage",
  stopped: "Stopped",
  running: "Running now",
};

/** Issue titles are other people's text: nothing in them may become a link, a tag or a new cell. */
const cell = (text: string): string =>
  text
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/[\\|`*_[\]@]/g, (c) => `&#${c.charCodeAt(0)};`);

function tallyRow(label: string, t: Tally): string {
  const range = t.intervalPercent ? ` (${t.intervalPercent[0]} to ${t.intervalPercent[1]}%)` : "";
  const rate = t.ratePercent === null ? "no tries" : `${t.ratePercent}%${range}`;
  const other = t.mergedAfterRestart + t.mergedByPerson;
  return `| ${label} | ${t.tried} | ${t.mergedAlone} | ${rate} | ${other} | ${t.prOpen} | ${t.stopped + t.declined} |`;
}

function issueRow(repo: string, r: IssueRecord): string {
  const url = `https://github.com/${repo}`;
  const pr = r.pr ? `[#${r.pr}](${url}/pull/${r.pr})` : "";
  const cost = r.costUsd === null ? "" : `$${r.costUsd.toFixed(2)}`;
  const last = r.runIds.at(-1);
  const group = `${r.group === "harder" ? " (harder)" : ""}${r.fresh ? " (fresh set)" : ""}`;
  const split = r.pieces
    ? ` (as ${r.pieces.map((n) => `[#${n}](${url}/issues/${n})`).join(", ")})`
    : "";
  return `| [#${r.issue}](${url}/issues/${r.issue}) ${cell(r.title)}${group}${split} | ${r.firstRunAt.slice(0, 10)} | ${OUTCOME_WORDS[r.outcome]} | ${cell(r.why)} | ${pr} | [${r.runIds.length}](${url}/actions/runs/${last}) | ${r.runMinutes} | ${cost} |`;
}

export function renderMarkdown(record: MergeRecord): string {
  const { all, last30Days, last7Days, harder, fresh, reasons, issues, repo } = record;
  return [
    "# Merge record",
    "",
    `Of ${all.tried} issues Shipwright tried in this repository since ${record.since}, ${all.mergedAlone} merged with no help.`,
    `Made from public GitHub data on ${record.generatedAt.slice(0, 16).replace("T", " ")} UTC. ${record.running} issue(s) running now are not counted yet.`,
    "How it counts: [ADR-0056](https://github.com/sethdford/shipwright/blob/main/docs/adr/0056-the-merge-record-counts-every-try.md).",
    "",
    "| Period | Tried | Merged with no help | Rate (95% interval) | Merged with help | PR open | Stopped or declined |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    tallyRow("All", all),
    tallyRow("Last 30 days", last30Days),
    tallyRow("Last 7 days", last7Days),
    ...(harder.tried ? [tallyRow("Harder issues, counted apart", harder)] : []),
    ...(fresh.tried ? [tallyRow(FRESH_WORDS, fresh)] : []),
    "",
    "## Why the rest did not merge on their own",
    "",
    "| Reason, from the last run | Issues |",
    "| --- | --- |",
    ...reasons.map((r) => `| ${cell(r.why)} | ${r.issues.length} |`),
    "",
    ...afterSection(record),
    "## Every issue",
    "",
    "| Issue | First run | Result | Why | PR | Runs | Minutes | Cost at API prices |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...issues.map((r) => issueRow(repo, r)),
    "",
  ].join("\n");
}
