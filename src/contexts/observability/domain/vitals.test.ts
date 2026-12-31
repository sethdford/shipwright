import { expect, test } from "bun:test";
import { computeBudgetTrajectory, parseVitalsPipelineState, recommendedActionFor } from "./vitals";
import { parseVitalsArgs } from "./vitals-args";

test("parseVitalsArgs handles modes, options, and errors", () => {
  const request = { issueNum: "", stateFile: null, artifactsDir: null };
  expect(parseVitalsArgs(["--help"])).toEqual({ ok: true, kind: "help" });
  expect(parseVitalsArgs(["--json", "--issue", "42"])).toEqual({
    ...{ ok: true, kind: "run", request: { ...request, issueNum: "42", mode: "json" } },
  });
  for (const mode of ["score", "verdict", "budget"] as const) {
    const parsed = parseVitalsArgs([`--${mode}`]);
    expect(parsed).toEqual({ ok: true, kind: "run", request: { ...request, mode } });
  }
  expect(parseVitalsArgs(["--bad"]).ok).toBe(false);
  expect(parseVitalsArgs(["--issue"]).ok).toBe(false);
});

test("the budget and the state file", () => {
  const spend = (dailyBudgetUsd: number, spent: number) =>
    computeBudgetTrajectory({ enabled: true, dailyBudgetUsd }, spent, 0.5, "build");
  expect([spend(10, 9.5), spend(10, 5), spend(50, 5)]).toEqual(["stop", "warn", "ok"]);
  const state = 'current_stage: build\nstage_progress: iteration 3\nelapsed: 4m\nissue: "42"\n';
  expect(parseVitalsPipelineState(state)).toEqual({
    ...{ stage: "build", iteration: 3, elapsed: "4m", issue: "42", status: "unknown", runId: "" },
  });
  expect(recommendedActionFor("abort")).toContain("start again");
});
