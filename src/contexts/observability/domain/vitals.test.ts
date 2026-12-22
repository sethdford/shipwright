import { describe, expect, test } from "bun:test";
import {
  computeBudgetScore,
  computeBudgetTrajectory,
  computeConvergence,
  computeErrorMaturity,
  computeHealthScore,
  computeHealthVerdict,
  computeMomentum,
  parseVitalsPipelineState,
  recommendedActionFor,
  resolveVitalsWeights,
} from "./vitals";
import { parseVitalsArgs } from "./vitals-args";
import { renderVitalsDashboard } from "./vitals-render";

describe("vitals domain", () => {
  test("parseVitalsArgs handles modes, options, and errors", () => {
    expect(parseVitalsArgs(["--help"])).toEqual({ ok: true, kind: "help" });
    expect(parseVitalsArgs(["--json", "--issue", "42"])).toEqual({
      ok: true,
      kind: "run",
      request: { issueNum: "42", stateFile: null, artifactsDir: null, mode: "json" },
    });
    expect(parseVitalsArgs(["--score"])).toEqual({
      ok: true,
      kind: "run",
      request: { issueNum: "", stateFile: null, artifactsDir: null, mode: "score" },
    });
    expect(parseVitalsArgs(["--verdict"])).toEqual({
      ok: true,
      kind: "run",
      request: { issueNum: "", stateFile: null, artifactsDir: null, mode: "verdict" },
    });
    expect(parseVitalsArgs(["--budget"])).toEqual({
      ok: true,
      kind: "run",
      request: { issueNum: "", stateFile: null, artifactsDir: null, mode: "budget" },
    });
    expect(parseVitalsArgs(["--bad"]).ok).toBe(false);
    expect(parseVitalsArgs(["--issue"]).ok).toBe(false);
  });

  test("computeMomentum scores neutral, advancing, and stagnant runs", () => {
    expect(computeMomentum(null, "build", 1, 10)).toBe(50);
    expect(
      computeMomentum(
        {
          snapshots: [
            { stage: "intake", iteration: 0, diff_lines: 0 },
            { stage: "build", iteration: 2, diff_lines: 120 },
          ],
          no_progress_count: 0,
        },
        "build",
        3,
        150,
      ),
    ).toBe(60);
    expect(
      computeMomentum(
        {
          snapshots: [
            { stage: "build", iteration: 1, diff_lines: 0 },
            { stage: "build", iteration: 1, diff_lines: 0 },
          ],
          no_progress_count: 3,
        },
        "build",
        1,
        0,
      ),
    ).toBe(0);
  });

  test("computeConvergence, computeBudgetScore, computeErrorMaturity", () => {
    expect(computeConvergence(0, null)).toBe(100);
    expect(
      computeConvergence(2, {
        snapshots: [
          { last_error: "e1" },
          { last_error: "e2" },
          { last_error: "" },
          { last_error: "" },
        ],
        no_progress_count: 0,
      }),
    ).toBe(100);
    expect(computeBudgetScore({ enabled: true, dailyBudgetUsd: 20 }, 5)).toBe(75);
    expect(computeBudgetScore({ enabled: false, dailyBudgetUsd: 20 }, 19)).toBe(100);
    expect(computeErrorMaturity(0, 0)).toBe(80);
    expect(computeErrorMaturity(10, 9)).toBe(20);
    expect(computeErrorMaturity(10, 5)).toBe(50);
    expect(computeErrorMaturity(10, 2)).toBe(60);
  });

  test("computeHealthScore, verdict, trajectory, and dashboard rendering", () => {
    const signals = { momentum: 50, convergence: 100, budget: 100, error_maturity: 80 };
    expect(computeHealthScore(signals)).toBe(79);
    expect(computeHealthVerdict(80, null)).toBe("continue");
    expect(computeHealthVerdict(55, null)).toBe("warn");
    expect(computeHealthVerdict(55, 40)).toBe("continue");
    expect(computeHealthVerdict(35, null)).toBe("intervene");
    expect(computeHealthVerdict(15, null)).toBe("abort");
    expect(recommendedActionFor("abort")).toContain("abort");
    expect(computeBudgetTrajectory({ enabled: true, dailyBudgetUsd: 10 }, 9.5, 0.5, "build")).toBe(
      "stop",
    );
    expect(computeBudgetTrajectory({ enabled: true, dailyBudgetUsd: 10 }, 5, 0.5, "build")).toBe(
      "warn",
    );
    expect(computeBudgetTrajectory({ enabled: true, dailyBudgetUsd: 50 }, 5, 0.5, "build")).toBe(
      "ok",
    );

    const parsed = parseVitalsPipelineState(
      'current_stage: build\nstage_progress: iteration 3\nelapsed: 4m\nissue: "42"\n',
    );
    expect(parsed).toEqual({ stage: "build", iteration: 3, elapsed: "4m", issue: "42" });
    expect(resolveVitalsWeights({ VITALS_WEIGHT_MOMENTUM: "40" }).momentum).toBe(40);

    const dash = renderVitalsDashboard(
      {
        health_score: 79,
        verdict: "continue",
        recommended_action: "continue",
        signals,
        pipeline: parsed,
        budget: { remaining: "unlimited", today_spent: "0.00" },
        errors: { total: 0, unique: 0 },
        prev_score: 70,
        ts: "2026-02-15T12:00:00Z",
      },
      "ok",
    );
    expect(dash).toContain("Pipeline Vitals — issue #42");
    expect(dash).toContain("Health Score:");
    expect(dash).toContain("improving");
  });
});
