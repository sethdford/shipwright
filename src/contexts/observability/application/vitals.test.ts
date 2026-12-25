import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { DEFAULT_VITALS_WEIGHTS } from "../domain/vitals";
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
    const jsonOut = await runVitals(
      store,
      { issueNum: "", stateFile: null, artifactsDir: null, mode: "json" },
      DEFAULT_VITALS_WEIGHTS,
    );
    const parsed = JSON.parse(jsonOut ?? "");
    expect(parsed.health_score).toBe(79);
    expect(parsed.verdict).toBe("continue");
    expect(parsed.signals).toEqual({
      momentum: 50,
      convergence: 100,
      budget: 100,
      error_maturity: 80,
    });

    const scoreOut = await runVitals(
      store,
      { issueNum: "", stateFile: null, artifactsDir: null, mode: "score" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(scoreOut).toBe("79");

    const verdictOut = await runVitals(
      store,
      { issueNum: "", stateFile: null, artifactsDir: null, mode: "verdict" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(verdictOut).toBe("continue");

    const budgetOut = await runVitals(
      store,
      { issueNum: "", stateFile: null, artifactsDir: null, mode: "budget" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(budgetOut).toBe("ok");

    const dashOut = await runVitals(
      store,
      { issueNum: "", stateFile: null, artifactsDir: null, mode: "dashboard" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(dashOut).toContain("Pipeline Vitals");
  });

  test("has no score to give without a pipeline run, but still reports the budget", async () => {
    const request = { issueNum: "", stateFile: null, artifactsDir: null };
    for (const mode of ["json", "score", "verdict", "dashboard"] as const) {
      const out = await runVitals(fakeVitalsStore(), { ...request, mode }, DEFAULT_VITALS_WEIGHTS);
      expect(out).toBeNull();
    }
    const budget = await runVitals(
      fakeVitalsStore(),
      { ...request, mode: "budget" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(budget).toBe("ok");
  });

  /** A build whose rounds end red with these errors, or green for "". */
  function build(errors: readonly string[], kind = "progressing"): readonly RunEvent[] {
    const at = (type: string, s: number, more = {}): RunEvent => ({
      type,
      ts: new Date(Date.UTC(2026, 1, 15, 11, 50, s)).toISOString(),
      ts_epoch: s,
      run_id: "pipeline-1",
      issue: 7,
      ...more,
    });
    const rounds = errors.flatMap((error, i) => [
      at("loop.test_gate", i + 3, {
        iteration: i + 1,
        passed: error === "",
        insertions: 60 * i,
        error,
      }),
      at("loop.progress", i + 3, { kind: i < 2 ? "progressing" : kind }),
    ]);
    return [
      at("pipeline.started", 0),
      at("stage.completed", 1, { stage: "plan" }),
      at("stage.started", 2, { stage: "build" }),
      ...rounds,
    ];
  }

  async function vitalsOf(events: readonly RunEvent[], issueNum = "7") {
    const store = fakeVitalsStore({ readRunEvents: async () => events });
    const request = { issueNum, stateFile: null, artifactsDir: null, mode: "json" } as const;
    return JSON.parse((await runVitals(store, request, DEFAULT_VITALS_WEIGHTS)) ?? "null");
  }

  test("tells a build that gets better from one that goes round in circles", async () => {
    const better = await vitalsOf(build(["a", "b", "", ""]));
    expect(better).toMatchObject({
      verdict: "continue",
      errors: { total: 2, unique: 2 },
      pipeline: { issue: "7", stage: "build", iteration: 4, status: "running", elapsed: "10m" },
    });
    const stuck = await vitalsOf(build(["x at 1", "x at 2", "x at 1", "x at 1"], "stalled"));
    expect(stuck.errors).toEqual({ total: 4, unique: 1 });
    expect(stuck.signals.momentum).toBeLessThan(better.signals.momentum);
    expect(["warn", "intervene", "abort"]).toContain(stuck.verdict);
    expect(stuck.prev_score).toBeGreaterThan(stuck.health_score);
  });

  test("says nothing about an issue that has no run", async () => {
    expect(await vitalsOf(build(["a"]), "8")).toBeNull();
  });
});
