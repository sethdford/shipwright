import { describe, expect, test } from "bun:test";
import { DEFAULT_VITALS_WEIGHTS } from "../domain/vitals";
import type { VitalsStore } from "../ports";
import { runVitals } from "./vitals";

function fakeVitalsStore(overrides: Partial<VitalsStore> = {}): VitalsStore {
  return {
    defaultStateFile: "/repo/.claude/pipeline-state.md",
    defaultArtifactsDir: "/repo/.claude/pipeline-artifacts",
    readPipelineState: async () => null,
    readProgress: async () => null,
    writeLastHealthScore: async () => {},
    readErrorStats: async () => ({ total: 0, unique: 0 }),
    readBudgetConfig: async () => ({ enabled: false, dailyBudgetUsd: 0 }),
    readTodaySpendUsd: async () => 0,
    readAverageStageCostUsd: async () => 0.5,
    readGitDiffInsertions: async () => 0,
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

  test("persists last_health_score when progress file exists", async () => {
    let saved: { issue: string; score: number } | undefined;
    const store = fakeVitalsStore({
      readPipelineState: async () => "current_stage: build\nstage_progress: iteration 3\n",
      readProgress: async () => ({
        snapshots: [
          { stage: "intake", iteration: 0, diff_lines: 0 },
          { stage: "build", iteration: 1, diff_lines: 50 },
          { stage: "build", iteration: 2, diff_lines: 120 },
        ],
        no_progress_count: 0,
      }),
      readGitDiffInsertions: async () => 150,
      writeLastHealthScore: async (issue, score) => {
        saved = { issue, score };
      },
    });
    const score = await runVitals(
      store,
      { issueNum: "1", stateFile: null, artifactsDir: null, mode: "score" },
      DEFAULT_VITALS_WEIGHTS,
    );
    expect(Number(score)).toBeGreaterThanOrEqual(0);
    expect(saved).toEqual({ issue: "1", score: Number(score) });
  });
});
