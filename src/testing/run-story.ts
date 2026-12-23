/** Journal rows of runs as the real daemon and pipeline write them, for tests of what the views say. */
import type { JournalRow } from "../shared/kernel/run-history";

const T0 = Date.parse("2026-12-22T14:16:10.000Z");
type Clock = (second: number) => string;

type End = "success" | "failure" | "waiting" | "killed";

export interface StoryRun {
  readonly issue: number;
  readonly title: string;
  readonly start: number;
  readonly end: End;
}

const STAGES = ["intake", "plan", "build", "test", "pr", "merge"];
export const STAGE_USD = 0.05;
export const PR_URL = "https://github.com/acme/calc/pull/";

function stageRows(run: StoryRun, stream: string, at: Clock): JournalRow[] {
  const cut = { success: 6, waiting: 5, failure: 3, killed: 2 }[run.end];
  const rows: JournalRow[] = STAGES.slice(0, cut).map((stage, i) => ({
    run_id: stream,
    type: run.end === "failure" && stage === "build" ? "stage.failed" : "stage.completed",
    at: at(run.start + 2 * (i + 1)),
    data: { stage, costUsd: stage === "build" ? STAGE_USD : 0 },
  }));
  if (run.end !== "waiting") return rows;
  const data = { stage: "merge", signal: "approve:merge" };
  return [...rows, { run_id: stream, type: "stage.gate_waiting", at: at(run.start + 12), data }];
}

const twice = (issue: number, type: string, at: string, data: JournalRow["data"]) =>
  ["daemon:events", `issue-${issue}`].map((run_id) => ({ run_id, type, at, data }));

/** What the run's end adds: its own total, the event that views count, and the daemon's note. */
function endRows(run: StoryRun, stream: string, at: Clock): JournalRow[] {
  const { issue, end } = run;
  const last = run.start + 13;
  const reap = twice(issue, "daemon.reap", at(last + 1), { issue, result: end, duration_s: 14 });
  if (end === "killed") return [];
  if (end === "waiting") return reap;
  const total = { costUsd: STAGE_USD, model: "sonnet", issueNumber: String(issue) };
  const done = {
    ts_epoch: Math.floor(Date.parse(at(last)) / 1000),
    run_id: stream,
    result: end,
    outcome: end === "success" ? "merged" : "failed",
    duration_s: 13,
    issue,
    ...(end === "success" ? { pr_url: `${PR_URL}${issue + 100}` } : {}),
    self_heal_cycles: 0,
    cost_usd: STAGE_USD,
  };
  return [
    { run_id: stream, type: "pipeline.cost", at: at(last), data: total },
    { run_id: stream, type: "cost.recorded", at: at(last), data: total },
    { run_id: "daemon:events", type: "pipeline.completed", at: at(last), data: done },
    ...reap,
  ];
}

/** The rows of `runs`, whose seconds count from `from`. */
export function storyRows(runs: readonly StoryRun[], from = T0): readonly JournalRow[] {
  const at: Clock = (second) => new Date(from + second * 1000).toISOString();
  const rows = runs.flatMap((run): JournalRow[] => {
    const { issue, title, start } = run;
    const stream = `pipeline-${issue}-${start}`;
    const spawned = { issue, title, template: "autonomous", pid: 4000 + issue };
    const cost = {
      ...{ inputTokens: 9000, outputTokens: 900, model: "sonnet", stage: "loop" },
      ...{ issue: String(issue), costUsd: STAGE_USD, tsEpoch: Date.parse(at(start + 5)) / 1000 },
    };
    return [
      ...twice(issue, "daemon.spawn", at(start), spawned),
      {
        ...{ run_id: stream, type: "pipeline.started", at: at(start) },
        data: { template: "autonomous", goal: title, issue: String(issue) },
      },
      ...(run.end === "killed"
        ? []
        : [{ run_id: "intelligence:costs", type: "cost.record", at: at(start + 5), data: cost }]),
      ...stageRows(run, stream, at),
      { run_id: stream, type: "pipeline.facts", at: at(start + 3), data: { prUrl: "" } },
      ...endRows(run, stream, at),
    ];
  });
  const started = { pid: 4000, watch_label: "shipwright", max_parallel: 2 };
  const daemon = [
    { run_id: "daemon:events", type: "daemon.started", at: at(-1), data: started },
    { run_id: "daemon:events", type: "daemon.poll", at: at(-1), data: { active: 0 } },
  ];
  return [...daemon, ...rows].sort((a, b) => a.at.localeCompare(b.at));
}

/** One of each end: shipped, failed, waits for a person, and still running. */
export const FOUR_RUNS: readonly StoryRun[] = [
  { issue: 1, title: "Add reaches", start: 0, end: "success" },
  { issue: 2, title: "Add below", start: 100, end: "failure" },
  { issue: 3, title: "Add multiply", start: 200, end: "waiting" },
  { issue: 4, title: "Add above", start: 300, end: "killed" },
];
