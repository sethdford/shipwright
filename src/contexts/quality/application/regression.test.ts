import { describe, expect, test } from "bun:test";
import { DEFAULT_THRESHOLDS, type RegressionMetrics } from "../domain/regression";
import type { RegressionPort } from "../regression-ports";
import { runRegression } from "./regression";

const measured = (over: Partial<RegressionMetrics> = {}): RegressionMetrics => ({
  timestamp: "2026-12-22T00:00:00Z",
  epoch: 1,
  test_count: 0,
  pass_count: 0,
  fail_count: 0,
  pass_rate: 0,
  script_count: 3,
  total_lines: 100,
  function_count: 9,
  syntax_errors: 0,
  ...over,
});

function repo(now: RegressionMetrics) {
  const said: string[] = [];
  let baseline: RegressionMetrics | null = null;
  const state = { now };
  const port: RegressionPort = {
    ensureThresholds: async () => {},
    readThresholds: async () => DEFAULT_THRESHOLDS,
    collectMetrics: async () => state.now,
    saveBaseline: async (name, text) => {
      baseline = JSON.parse(text);
      return name;
    },
    readLatestBaseline: async () => baseline,
    listHistory: async () =>
      baseline ? [{ fileName: "b.json", isLatest: true, metrics: baseline }] : [],
    emitRegressionEvent: async () => {},
  };
  const line = (text: string) => void said.push(text);
  const ask = async (...args: string[]) => {
    const code = await runRegression(args, port, { out: line, err: line });
    return { code, text: said.splice(0).join("\n") };
  };
  return { ask, state };
}

describe("regression", () => {
  test("a repository with nothing to measure gets no baseline", async () => {
    const { ask } = repo(measured({ script_count: 0 }));
    const saved = await ask("baseline", "--save");
    expect(saved.code).toBe(1);
    expect(saved.text).toContain("Nothing to measure");
    expect((await ask("check")).text).toContain("No baseline found");
    expect((await ask("report")).code).toBe(1);
    expect((await ask("history")).text).toContain("No baselines found");
  });

  test("a pass rate without test results is not a drop", async () => {
    const { ask, state } = repo(measured());
    expect((await ask("baseline", "--save")).code).toBe(0);
    state.now = measured({ test_count: 10, pass_count: 5, pass_rate: 50 });
    const check = await ask("check");
    expect(check.code).toBe(0);
    expect(check.text).toContain("Pass Rate: not compared");
  });

  test("fewer functions and failing tests are regressions", async () => {
    const { ask, state } = repo(measured({ test_count: 10, pass_count: 10, pass_rate: 100 }));
    await ask("baseline");
    state.now = measured({ test_count: 10, pass_count: 8, pass_rate: 80, function_count: 5 });
    const check = await ask("check");
    expect(check.code).toBe(1);
    expect(check.text).toContain("2 regression(s)");
    expect((await ask("report", "--md")).text).toContain("| Functions | 9 | 5 | -4 |");
    expect((await ask("report")).text).toContain("Source files:  3");
    expect(JSON.parse((await ask("report", "--json")).text).current.pass_rate).toBe(80);
    expect((await ask("history")).text).toContain("Tests:  10");
  });

  test("check --json prints only the verdict, and null when nothing was compared", async () => {
    const { ask, state } = repo(measured());
    const verdict = async () => {
      const { text } = await ask("check", "--json");
      return JSON.parse(text.slice(text.indexOf("{"))).has_regression;
    };
    expect(await verdict()).toBeNull();
    await ask("baseline");
    expect(await verdict()).toBe(false);
    state.now = measured({ syntax_errors: 1 });
    expect(await verdict()).toBe(true);
    expect((await ask("check", "--json")).code).toBe(1);
  });

  test("a baseline of nothing is not a pass", async () => {
    const { ask, state } = repo(measured());
    await ask("baseline");
    state.now = measured({ script_count: 0 });
    expect((await ask("check")).code).toBe(1);
    expect((await ask("sweep")).code).toBe(1);
    expect((await ask("help")).code).toBe(0);
  });
});
