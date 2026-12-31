import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import type { VitalsStore } from "../ports";
import { runVitals } from "./vitals";

function fakeVitalsStore(overrides: Partial<VitalsStore> = {}): VitalsStore {
  return {
    defaultStateFile: "/repo/.claude/pipeline-state.md",
    defaultArtifactsDir: "/repo/.claude/pipeline-artifacts",
    readPipelineState: async () => null,
    readRunEvents: async () => [],
    errorSignature: (error) => error.replace(/\d+/g, "0"),
    readErrorStats: async () => ({ total: 0, unique: 0 }),
    readBudgetConfig: async () => ({ enabled: false, dailyBudgetUsd: 0 }),
    readTodaySpendUsd: async () => 0,
    readAverageStageCostUsd: async () => 0.5,
    now: () => new Date("2026-02-15T12:00:00Z"),
    ...overrides,
  };
}

describe("vitals application", () => {
  test("produces JSON, score, verdict, budget, and dashboard views", async () => {
    const store = fakeVitalsStore({ readPipelineState: async () => "current_stage: build\n" });
    const jsonOut = await runVitals(store, {
      issueNum: "",
      stateFile: null,
      artifactsDir: null,
      mode: "json",
    });
    const parsed = JSON.parse(jsonOut ?? "");
    // Nothing has ended here, so there is nothing to judge by, and it says so.
    expect(parsed).toMatchObject({ health_score: null, verdict: "unknown", evidence: null });

    const scoreOut = await runVitals(store, {
      issueNum: "",
      stateFile: null,
      artifactsDir: null,
      mode: "score",
    });
    expect(scoreOut).toBe("unknown");

    const verdictOut = await runVitals(store, {
      issueNum: "",
      stateFile: null,
      artifactsDir: null,
      mode: "verdict",
    });
    expect(verdictOut).toBe("unknown");

    const budgetOut = await runVitals(store, {
      issueNum: "",
      stateFile: null,
      artifactsDir: null,
      mode: "budget",
    });
    expect(budgetOut).toBe("ok");

    const dashOut = await runVitals(store, {
      issueNum: "",
      stateFile: null,
      artifactsDir: null,
      mode: "dashboard",
    });
    expect(dashOut).toContain("Pipeline Vitals");
  });

  test("has no score to give without a pipeline run, but still reports the budget", async () => {
    const request = { issueNum: "", stateFile: null, artifactsDir: null };
    for (const mode of ["json", "score", "verdict", "dashboard"] as const) {
      const out = await runVitals(fakeVitalsStore(), { ...request, mode });
      expect(out).toBeNull();
    }
    const budget = await runVitals(fakeVitalsStore(), { ...request, mode: "budget" });
    expect(budget).toBe("ok");
  });

  const NOW = Date.parse("2026-12-30T01:00:00Z") / 1000;
  /** A run that has been building for some minutes, after 20 of which the slow ones failed. */
  const building = (minutes: number): readonly RunEvent[] => {
    const at = (type: string, ago: number, more = {}): RunEvent => ({
      ...{ type, ts: new Date((NOW - ago) * 1000).toISOString(), ts_epoch: NOW - ago },
      ...{ run_id: "now", issue: 777, ...more },
    });
    return [
      ...manyRuns(20, (i, ago) => endedRun(ago, i % 3 > 0, {}, [["build", i % 3 > 0 ? 10 : 60]])),
      at("pipeline.started", minutes * 60 + 5),
      at("stage.started", minutes * 60, { stage: "build" }),
      at("loop.test_gate", 2, { iteration: 1, passed: false, error: "x at 1" }),
      at("loop.test_gate", 1, { iteration: 2, passed: false, error: "x at 2" }),
      // The agent's part of the third round is over, and nobody has tested it yet.
      at("loop.iteration", 0, { iteration: 3 }),
    ];
  };

  async function vitalsOf(
    events: readonly RunEvent[],
    issueNum = "777",
    mode: "json" | "dashboard" = "json",
  ) {
    const store = fakeVitalsStore({
      readRunEvents: async () => events,
      now: () => new Date(NOW * 1000),
    });
    return runVitals(store, { issueNum, stateFile: null, artifactsDir: null, mode });
  }

  test("tells a run at its usual pace from one where earlier runs failed", async () => {
    const usual = JSON.parse((await vitalsOf(building(5))) ?? "");
    expect(usual).toMatchObject({
      ...{ verdict: "continue", errors: { total: 2, unique: 1 } },
      evidence: { runs: 20, runs_in_this_place: 20 },
      pace: { in_stage_s: 300, usual_s: 600 },
      pipeline: { issue: "777", stage: "build", iteration: 2, status: "running", elapsed: "5m" },
    });
    const late = JSON.parse((await vitalsOf(building(30))) ?? "");
    expect(late.verdict).toBe("abort");
    expect(late.health_score).toBeLessThan(usual.health_score / 2);
    const text = await vitalsOf(building(30), "777", "dashboard");
    expect(text).toContain("7 of the last 20 runs were in this place");
    expect(text).toContain("stop it and start again");
  });

  test("a run that ended has no odds any more", async () => {
    const end = { ...building(5)[20], type: "pipeline.completed", result: "success" } as RunEvent;
    const report = JSON.parse((await vitalsOf([...building(5), end])) ?? "");
    expect(report).toMatchObject({ health_score: null, verdict: "ended" });
    expect(report.pace.in_stage_s).toBe(0);
  });

  test("says nothing about an issue that has no run", async () => {
    expect(await vitalsOf(building(5), "8888")).toBeNull();
  });
});
