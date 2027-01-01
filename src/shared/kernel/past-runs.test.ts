import { describe, expect, test } from "bun:test";
import { endedRun } from "../../testing/past-runs";
import { pastRuns, pastRunsHere, runsOfRepo, secondsIn, verdictOnRun } from "./past-runs";
import type { RunEvent } from "./run-history";

const event = (type: string, s: number, more: Record<string, unknown> = {}): RunEvent => ({
  ...{ type, ts: new Date(s * 1000).toISOString(), ts_epoch: s, run_id: "a", issue: 5 },
  ...more,
});

describe("what a run's end says about how well runs work", () => {
  test.each([
    [{ outcome: "merged" }, "shipped"],
    [{ outcome: "waiting_for_person" }, "shipped"],
    [{ outcome: "pr_open" }, "shipped"],
    [{ outcome: "pr_open", failed_stage: "steward" }, "failed"],
    [{ result: "success" }, "shipped"],
    [{ result: "failure" }, "failed"],
    [{ outcome: "failed", failed_stage: "build", reason: "already done: x" }, "neither"],
    [{ outcome: "failed", failed_stage: "intake", reason: "issue #5 is closed" }, "neither"],
    [{ outcome: "failed", failed_stage: "test", reason: "issue #5 is closed" }, "failed"],
  ] as const)("%o is %s", (end, verdict) => {
    expect(verdictOnRun(end)).toBe(verdict);
  });
});

describe("past runs", () => {
  test("a GitHub run is told by its last event alone", () => {
    const [run] = pastRuns([
      endedRun(2, false, { size: "fast", topology: "solo", repo: "o/r", reason: "red" }, [
        ["plan", 1, 0.1, "opus"],
        ["build", 9, 2, "sonnet"],
      ]),
    ]);
    expect(run).toMatchObject({
      ...{ issue: "2", shipped: false, size: "fast", topology: "solo", failedStage: "build" },
      ...{ reason: "red", costUsd: 2.1 },
      stages: [
        { stage: "plan", ok: true, seconds: 60, costUsd: 0.1, model: "opus" },
        { stage: "build", ok: false, seconds: 540, costUsd: 2, model: "sonnet" },
      ],
    });
    expect((run?.endedAt ?? 0) - (run?.startedAt ?? 0)).toBe(600);
  });

  test("a resumed run counts the cost and the time of all its tries", () => {
    const stage = (name: string, seconds: number, cost_usd: number) => ({
      ...{ stage: name, ok: name !== "steward", seconds, cost_usd },
    });
    const first = [stage("build", 500, 3), stage("steward", 46, 0.25)];
    const end = (at: number, duration_s: number, cost_usd: number, timeline: unknown) =>
      event("pipeline.completed", at, {
        ...{ result: "failure", failed_stage: "steward", duration_s, cost_usd, timeline },
      });
    const runs = pastRuns([
      end(1000, 546, 3.25, first),
      end(1300, 126, 0.5, [...first, stage("steward", 126, 0.5)]),
    ]);
    expect(runs).toMatchObject([{ costUsd: 3.75, startedAt: 1300 - 672, endedAt: 1300 }]);
  });

  test("a run of this machine is told by its stages", () => {
    const [run] = pastRuns([
      event("pipeline.started", 100, { pipeline: "tdd" }),
      event("stage.completed", 130, { stage: "build", duration_s: 30, stage_cost_usd: 1 }),
      event("stage.failed", 140, { stage: "test", duration_s: 10 }),
      event("stage.completed", 190, { stage: "test", duration_s: 50 }),
      event("pipeline.completed", 200, { result: "success" }),
    ]);
    expect(run).toMatchObject({ shipped: true, template: "tdd", startedAt: 100, endedAt: 200 });
    expect(run && secondsIn(run, "test")).toBe(50);
    expect(run && secondsIn(run, "review")).toBeNull();
  });

  test("a run without an end failed once a later run of its issue began", () => {
    const first = [event("pipeline.started", 1), event("stage.completed", 5, { stage: "plan" })];
    expect(pastRuns(first)).toEqual([]);
    const again = event("pipeline.started", 9, { run_id: "b" });
    expect(pastRuns([...first, again])).toMatchObject([{ id: "a", shipped: false }]);
    // It had asked a person, so nothing killed it.
    const asked = event("stage.gate_waiting", 6, { stage: "merge" });
    expect(pastRuns([...first, asked, again])).toEqual([]);
  });

  test("a stopped run failed, a waiting one with a pull request shipped, an outage says nothing", () => {
    const end = (type: string, more = {}) => pastRuns([event(type, 9, more)]).map((r) => r.shipped);
    expect(end("pipeline.stopped", { failed_stage: "build" })).toEqual([false]);
    expect(end("pipeline.waiting", { pr_url: "u" })).toEqual([true]);
    expect(end("pipeline.waiting")).toEqual([]);
    expect(end("pipeline.completed", { outcome: "infra_blocked" })).toEqual([]);
  });

  test("two old events without a run id are two runs, and broken stages are left out", () => {
    const old = [1, 2].map((s) => event("pipeline.completed", s, { run_id: undefined }));
    expect(pastRuns(old)).toHaveLength(2);
    const [run] = pastRuns([endedRun(1, true, { timeline: [null, 3, {}, { stage: "pr" }] })]);
    expect(run?.stages).toEqual([{ stage: "pr", ok: true, seconds: null, costUsd: null }]);
  });

  test("only runs of this repository count, and those that name none", async () => {
    const events = ["o/r", "o/x", undefined].map((repo, i) => endedRun(3 - i, true, { repo }));
    const here = { runEvents: async () => events, repoName: async () => "o/r" };
    expect((await pastRunsHere(here)).map((run) => run.repo)).toEqual(["o/r", undefined]);
    expect(runsOfRepo(pastRuns(events), undefined)).toHaveLength(3);
  });
});
