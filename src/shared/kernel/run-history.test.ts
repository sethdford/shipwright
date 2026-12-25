import { describe, expect, test } from "bun:test";
import { FOUR_RUNS, PR_URL, STAGE_USD, storyRows } from "../../testing/run-story";
import {
  mergeHistories,
  type RunEvent,
  spendEvents,
  toRunEvent,
  toRunEvents,
  totalSpend,
} from "./run-history";
import { countRuns, daemonHistory, summarizeRuns } from "./run-summary";

const log = (...lines: Record<string, unknown>[]): RunEvent[] =>
  lines.map((line) => toRunEvent(line)).filter((event) => event !== null);

const events = toRunEvents(storyRows(FOUR_RUNS));

describe("the run history", () => {
  test("tells each fact once, and names the issue in every event of a run", () => {
    expect(events.filter((e) => e.type === "daemon.spawn")).toHaveLength(4);
    expect(events.some((e) => e.type === "pipeline.facts" || e.type === "pipeline.cost")).toBe(
      false,
    );
    const build = events.find((e) => e.type === "stage.completed" && e.stage === "build");
    expect(build).toMatchObject({ issue: 1, pipeline: "autonomous", duration_s: 2 });
  });

  test("a stage's price is not a second charge next to the ledger's", () => {
    // The killed run could not report its last call; the other three did.
    expect(totalSpend(events)).toBeCloseTo(3 * STAGE_USD, 9);
    expect(spendEvents(events).map((e) => e.type)).toEqual(Array(3).fill("cost.record"));
  });

  test("a run without ledger rows counts by its own total", () => {
    const old = log(
      { type: "pipeline.completed", issue: 9, result: "success", cost_usd: 2 },
      { type: "cost.record", issue: 8, cost_usd: 1 },
      { type: "pipeline.completed", issue: 8, result: "success", cost_usd: 1 },
    );
    expect(totalSpend(old)).toBe(3);
  });

  test("an event in both logs counts once", () => {
    const line = { ts: "2026-01-15T10:00:00Z", type: "pipeline.completed", issue: "#5" };
    const rows = [{ run_id: "daemon:events", type: line.type, at: line.ts, data: { issue: 5 } }];
    expect(mergeHistories(log(line), toRunEvents(rows))).toHaveLength(1);
  });

  test("a build loop's rounds belong to the pipeline run that it works for", () => {
    const at = "2026-01-15T10:00:00Z";
    const rows = [
      { run_id: "pipeline-1", type: "pipeline.started", at, data: { issue: "7", repo: "a/b" } },
      { run_id: "loop-1", type: "loop.started", at, data: { pipeline_run: "pipeline-1" } },
      { run_id: "loop-1", type: "loop.test_gate", at, data: { iteration: 1 } },
      { run_id: "loop-2", type: "loop.test_gate", at, data: { iteration: 1 } },
    ];
    const gates = toRunEvents(rows).filter((e) => e.type === "loop.test_gate");
    expect(gates.map((e) => [e.run_id, e.issue, e.repo])).toEqual([
      ["pipeline-1", 7, "a/b"],
      [undefined, undefined, undefined],
    ]);
  });

  test("a line without a type is no event, and one without a time still counts", () => {
    expect(toRunEvent({ issue: 1 })).toBeNull();
    expect(toRunEvent({ type: "x" })).toEqual({ type: "x", ts: "", ts_epoch: 0 });
  });
});

describe("the runs in a history", () => {
  const runs = summarizeRuns(events);

  test("each end has its own status", () => {
    expect(runs.map((r) => [r.issue, r.status, r.lastStage])).toEqual([
      ["1", "success", "merge"],
      ["2", "failure", "build"],
      ["3", "waiting", "merge"],
      ["4", "running", "plan"],
    ]);
    expect(countRuns(runs)).toEqual({ total: 4, active: 1, waiting: 1, succeeded: 1, failed: 1 });
    expect(runs[0]).toMatchObject({ merged: true, prUrl: `${PR_URL}101`, costUsd: STAGE_USD });
    expect(runs[2]?.merged).toBe(false);
  });

  test("a run that a newer one replaced stopped; it did not fail and it does not run", () => {
    const again = { issue: 4, title: "Add above", start: 400, end: "success" } as const;
    const both = summarizeRuns(toRunEvents(storyRows([...FOUR_RUNS, again])));
    expect(both.filter((r) => r.issue === "4").map((r) => r.status)).toEqual([
      "stopped",
      "success",
    ]);
  });

  test("a waiting run that is resumed is one run", () => {
    const id = { run_id: "pipeline-3-200", issue: 3 };
    const resumed = [
      ...events,
      ...log(
        { ...id, type: "pipeline.started", ts: "2026-12-22T15:00:00Z" },
        { ...id, type: "stage.completed", stage: "merge", ts: "2026-12-22T15:01:00Z" },
        { ...id, type: "pipeline.completed", result: "success", ts: "2026-12-22T15:01:01Z" },
      ),
    ];
    const third = summarizeRuns(resumed).filter((r) => r.issue === "3");
    expect(third.map((r) => [r.status, r.merged])).toEqual([["success", true]]);
  });

  test("the reaper ends a run whose process died without a word", () => {
    const dead = log(
      { type: "pipeline.started", issue: 6, run_id: "p6" },
      { type: "daemon.reap", issue: 6, result: "failure" },
    );
    expect(summarizeRuns(dead)[0]?.status).toBe("failure");
  });

  test("reads the names of the older log", () => {
    const old = log(
      { type: "pipeline_start", issue: 1, job_id: "job-1" },
      { type: "pipeline_failed", issue: 1, job_id: "job-1", duration_secs: 60 },
      { type: "pipeline_complete", issue: 2 },
    );
    expect(summarizeRuns(old).map((r) => [r.id, r.status, r.durationS])).toEqual([
      ["job-1", "failure", 60],
      ["issue-2", "success", 0],
    ]);
  });

  test("the daemon has in hand what it started and did not reap", () => {
    const { active, ended, startedAt } = daemonHistory(events);
    expect(active.map((job) => [job.issue, job.title])).toEqual([[4, "Add above"]]);
    expect(ended.map(({ event }) => event.result)).toEqual(["success", "failure", "waiting"]);
    expect(startedAt).toBe("2026-12-22T14:16:09.000Z");
  });
});
