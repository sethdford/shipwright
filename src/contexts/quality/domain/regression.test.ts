import { describe, expect, test } from "bun:test";
import {
  baselineFileName,
  compareRegressionMetrics,
  DEFAULT_THRESHOLDS,
  parseRegressionArgs,
  type RegressionMetrics,
  renderRegressionHelp,
  renderRegressionReport,
} from "./regression";

const BASE: RegressionMetrics = {
  timestamp: "2026-12-18T12:00:00Z",
  epoch: 1797595200,
  test_count: 100,
  pass_count: 100,
  fail_count: 0,
  pass_rate: 100.0,
  script_count: 10,
  total_lines: 1000,
  function_count: 40,
  syntax_errors: 0,
};

describe("regression domain", () => {
  test("parses subcommands and report formats", () => {
    expect(parseRegressionArgs([])).toEqual({ kind: "help" });
    expect(parseRegressionArgs(["baseline", "--save"])).toEqual({ kind: "baseline", save: true });
    expect(parseRegressionArgs(["check"])).toEqual({ kind: "check", json: false });
    expect(parseRegressionArgs(["check", "--json"])).toEqual({ kind: "check", json: true });
    expect(parseRegressionArgs(["report", "--json"])).toEqual({ kind: "report", format: "json" });
    expect(parseRegressionArgs(["report", "--markdown"])).toEqual({
      kind: "report",
      format: "markdown",
    });
    expect(parseRegressionArgs(["history"])).toEqual({ kind: "history" });
    expect(parseRegressionArgs(["bogus"])).toEqual({ kind: "unknown", cmd: "bogus" });
    expect(renderRegressionHelp()).toContain("METRICS TRACKED");
    expect(baselineFileName("2026-12-18T12:00:00Z")).toBe("baseline-20261218120000.json");
  });

  test("detects regressions and improvements against thresholds", () => {
    const clean = compareRegressionMetrics(BASE, BASE, DEFAULT_THRESHOLDS);
    expect(clean.regressions).toBe(0);

    const regressed = compareRegressionMetrics(
      BASE,
      { ...BASE, test_count: 90, pass_rate: 88.0, total_lines: 1300, syntax_errors: 2 },
      DEFAULT_THRESHOLDS,
    );
    expect(regressed.regressions).toBe(4);

    const improved = compareRegressionMetrics(
      { ...BASE, test_count: 90, pass_rate: 90.0, syntax_errors: 1 },
      BASE,
      DEFAULT_THRESHOLDS,
    );
    expect(improved.regressions).toBe(0);
    expect(improved.improvements).toBe(3);
  });

  test("removing a little code is no regression, losing much of it is", () => {
    const fewer = (functions: number) =>
      compareRegressionMetrics(BASE, { ...BASE, function_count: functions }).regressions;
    expect(fewer(39)).toBe(0);
    expect(fewer(20)).toBe(1);
    expect(compareRegressionMetrics(BASE, { ...BASE, test_count: 99 }).regressions).toBe(1);
  });

  test("renders text, markdown, and json reports", () => {
    const md = renderRegressionReport(BASE, { ...BASE, test_count: 105 }, "markdown");
    expect(md).toContain("| Test Count | 100 | 105 | +5 |");
    const json = JSON.parse(renderRegressionReport(BASE, BASE, "json")) as {
      baseline: RegressionMetrics;
      current: RegressionMetrics;
    };
    expect(json.baseline.test_count).toBe(100);
    expect(renderRegressionReport(BASE, BASE, "text")).toContain("Regression Report");
  });
});
