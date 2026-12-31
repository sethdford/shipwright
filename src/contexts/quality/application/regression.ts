/** Use case for `shipwright regression` (F2 — depends on ports only). */
import { eventLine } from "../../../shared/kernel/event-log";
import {
  baselineFileName,
  compareRegressionMetrics,
  DEFAULT_THRESHOLDS,
  isMeasured,
  NOT_COMPARED,
  parseRegressionArgs,
  type RegressionCheckResult,
  type RegressionVerdict,
  renderRegressionHelp,
  renderRegressionReport,
  serializeJsonPretty,
} from "../domain/regression";
import type { RegressionPort } from "../regression-ports";

export interface RegressionIO {
  out(line: string): void;
  err(line: string): void;
}

function nothingMeasured(io: RegressionIO): number {
  io.err("✗ Nothing to measure: git tracks no source files here, and there are no test results.");
  return 1;
}

async function handleBaseline(
  save: boolean,
  port: RegressionPort,
  io: RegressionIO,
): Promise<number> {
  await port.ensureThresholds(serializeJsonPretty(DEFAULT_THRESHOLDS));
  io.out("▸ Collecting current metrics...");
  const metrics = await port.collectMetrics();
  if (!isMeasured(metrics)) return nothingMeasured(io);
  const fileName = baselineFileName(metrics.timestamp);
  const savedPath = await port.saveBaseline(fileName, serializeJsonPretty(metrics));
  const fields = {
    timestamp: metrics.timestamp,
    test_count: metrics.test_count,
    pass_rate: metrics.pass_rate,
    script_count: metrics.script_count,
    total_lines: metrics.total_lines,
  };
  await port.emitRegressionEvent(
    "regression.baseline",
    metrics.timestamp,
    fields,
    eventLine(metrics.timestamp, "regression.baseline", fields),
  );
  io.out(`✓ Baseline saved: ${savedPath}`);
  if (save) io.out("✓ Baseline committed as reference point");
  io.out("");
  io.out("Metrics");
  io.out(`  Test Count: ${metrics.test_count}`);
  io.out(`  Pass Rate:  ${metrics.pass_rate}%`);
  io.out(`  Sources:    ${metrics.script_count}`);
  io.out(`  Lines:      ${metrics.total_lines}`);
  io.out(`  Functions:  ${metrics.function_count}`);
  io.out(`  Syntax Err: ${metrics.syntax_errors}`);
  return 0;
}

/** The same check with its result as JSON on stdout. Exit codes stay as they are. */
async function handleJsonCheck(port: RegressionPort, io: RegressionIO): Promise<number> {
  const quiet: RegressionIO = { out: () => {}, err: io.err };
  let verdict: RegressionVerdict = NOT_COMPARED;
  const code = await handleCheck(port, quiet, (result) => {
    verdict = { has_regression: result.regressions > 0, ...result };
  });
  io.out(JSON.stringify(verdict, null, 2));
  return code;
}

async function handleCheck(
  port: RegressionPort,
  io: RegressionIO,
  onResult: (result: RegressionCheckResult) => void = () => {},
): Promise<number> {
  await port.ensureThresholds(serializeJsonPretty(DEFAULT_THRESHOLDS));
  const baseline = await port.readLatestBaseline();
  if (!baseline) {
    io.err("✗ No baseline found. Run 'shipwright regression baseline' first.");
    return 1;
  }
  io.out("▸ Comparing current metrics against baseline...");
  const current = await port.collectMetrics();
  if (!isMeasured(baseline) && !isMeasured(current)) return nothingMeasured(io);
  const thresholds = await port.readThresholds();
  const res = compareRegressionMetrics(baseline, current, thresholds);
  onResult(res);
  io.out("");
  io.out("▸ Regression Analysis");
  io.out("");
  for (const line of res.lines) io.out(line);
  io.out("");
  const status = res.regressions === 0 ? "pass" : "fail";
  const fields = { status, regressions: res.regressions, improvements: res.improvements };
  await port.emitRegressionEvent(
    "regression.check",
    current.timestamp,
    fields,
    eventLine(current.timestamp, "regression.check", fields),
  );
  if (res.regressions === 0) {
    io.out("✓ No regressions detected");
    return 0;
  }
  io.err(`✗ ${res.regressions} regression(s) detected, ${res.improvements} improvement(s)`);
  return 1;
}

async function handleReport(
  format: "text" | "json" | "markdown",
  port: RegressionPort,
  io: RegressionIO,
): Promise<number> {
  await port.ensureThresholds(serializeJsonPretty(DEFAULT_THRESHOLDS));
  const baseline = await port.readLatestBaseline();
  if (!baseline) {
    io.err("✗ No baseline found. Run 'shipwright regression baseline' first.");
    return 1;
  }
  const current = await port.collectMetrics();
  io.out(renderRegressionReport(baseline, current, format));
  return 0;
}

async function handleHistory(port: RegressionPort, io: RegressionIO): Promise<number> {
  await port.ensureThresholds(serializeJsonPretty(DEFAULT_THRESHOLDS));
  const entries = await port.listHistory(10);
  if (entries.length === 0) {
    io.out("⚠ No baselines found. Run 'shipwright regression baseline' to create one.");
    return 0;
  }
  io.out("▸ Baseline History (last 10)");
  io.out("");
  for (const e of entries) {
    const mark = e.isLatest ? "*" : " ";
    io.out(
      `${mark} ${e.metrics.timestamp.padEnd(30)} Tests: ${String(e.metrics.test_count).padStart(3)}  Pass: ${e.metrics.pass_rate.toFixed(1).padStart(5)}%  Lines: ${String(e.metrics.total_lines).padStart(6)}`,
    );
  }
  io.out("");
  io.out("* = Latest baseline");
  return 0;
}

export async function runRegression(
  args: readonly string[],
  port: RegressionPort,
  io: RegressionIO,
): Promise<number> {
  const action = parseRegressionArgs(args);
  if (action.kind === "help") {
    io.out(renderRegressionHelp());
    return 0;
  }
  if (action.kind === "unknown") {
    io.err(`✗ Unknown command: ${action.cmd}`);
    io.out("");
    io.out(renderRegressionHelp());
    return 1;
  }
  if (action.kind === "baseline") return handleBaseline(action.save, port, io);
  if (action.kind === "check")
    return action.json ? handleJsonCheck(port, io) : handleCheck(port, io);
  if (action.kind === "report") return handleReport(action.format, port, io);
  return handleHistory(port, io);
}
