/** Pure domain logic for `shipwright regression` (F1 — no I/O). */

export interface RegressionMetrics {
  readonly timestamp: string;
  readonly epoch: number;
  readonly test_count: number;
  readonly pass_count: number;
  readonly fail_count: number;
  readonly pass_rate: number;
  readonly script_count: number;
  readonly total_lines: number;
  readonly function_count: number;
  readonly syntax_errors: number;
}

export interface RegressionThresholds {
  readonly test_count_decrease: boolean;
  readonly pass_rate_drop: number;
  readonly line_count_increase: number;
  readonly syntax_errors: boolean;
  readonly function_count_decrease: boolean;
}

export const DEFAULT_THRESHOLDS: RegressionThresholds = {
  test_count_decrease: true,
  pass_rate_drop: 5.0,
  line_count_increase: 20.0,
  syntax_errors: true,
  function_count_decrease: true,
};

export type RegressionReportFormat = "text" | "json" | "markdown";

export type RegressionAction =
  | { readonly kind: "baseline"; readonly save: boolean }
  | { readonly kind: "check"; readonly json: boolean }
  | { readonly kind: "report"; readonly format: RegressionReportFormat }
  | { readonly kind: "history" }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly cmd: string };

export interface RegressionCheckResult {
  readonly regressions: number;
  readonly improvements: number;
  readonly lines: readonly string[];
}

export function parseRegressionArgs(args: readonly string[]): RegressionAction {
  const [cmd = "help", ...rest] = args;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return { kind: "help" };
  if (cmd === "baseline") return { kind: "baseline", save: rest.includes("--save") };
  if (cmd === "check") return { kind: "check", json: rest.includes("--json") };
  if (cmd === "history") return { kind: "history" };
  if (cmd === "report") {
    let format: RegressionReportFormat = "text";
    for (const a of rest) {
      if (a === "--json" || a === "json") format = "json";
      else if (a === "--markdown" || a === "--md" || a === "markdown" || a === "md")
        format = "markdown";
    }
    return { kind: "report", format };
  }
  return { kind: "unknown", cmd };
}

export function serializeJsonPretty(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function baselineFileName(timestamp: string): string {
  const compact = timestamp.replace(/[:T-]/g, "").replace(/Z$/, "");
  return `baseline-${compact}.json`;
}

function pctDiff(base: number, curr: number): number {
  if (base === 0) return 0;
  return Math.round(((curr - base) / base) * 1000) / 10;
}

type Change = "regression" | "improvement" | "same";

function compareDirectional(
  name: string,
  base: number,
  curr: number,
  direction: "decrease" | "increase",
  thresholdPct: number,
): { status: Change; line?: string } {
  const pct = pctDiff(base, curr);
  if (direction === "decrease") {
    if (curr < base * (1 - thresholdPct / 100))
      return { status: "regression", line: `✗ ${name}: ${base} → ${curr} (${pct}%)` };
    if (curr > base)
      return { status: "improvement", line: `✓ ${name}: ${base} → ${curr} (improved)` };
    return { status: "same" };
  }
  if (pct > thresholdPct)
    return { status: "regression", line: `✗ ${name}: ${base} → ${curr} (+${pct}%)` };
  if (curr < base)
    return { status: "improvement", line: `✓ ${name}: ${base} → ${curr} (improved)` };
  return { status: "same" };
}

function comparePassRate(
  base: number,
  curr: number,
  maxDrop: number,
): { status: "regression" | "improvement" | "same"; line: string } {
  const drop = Math.round((base - curr) * 10) / 10;
  if (drop > maxDrop) {
    return { status: "regression", line: `✗ Pass Rate: ${base}% → ${curr}% (drop: ${drop}%)` };
  }
  if (curr > base) return { status: "improvement", line: `✓ Pass Rate: ${base}% → ${curr}%` };
  return { status: "same", line: `= Pass Rate: ${base}% → ${curr}%` };
}

function compareSyntaxErrors(
  base: number,
  curr: number,
): { status: "regression" | "improvement" | "same"; line: string } {
  if (curr > base) return { status: "regression", line: `✗ Syntax Errors: ${base} → ${curr}` };
  if (curr < base) return { status: "improvement", line: `✓ Syntax Errors: ${base} → ${curr}` };
  return { status: "same", line: `= Syntax Errors: ${base} → ${curr}` };
}

/** What `check --json` prints: the workflow decides on `has_regression`, which is null when nothing was compared. */
export interface RegressionVerdict extends RegressionCheckResult {
  readonly has_regression: boolean | null;
}

export const NOT_COMPARED: RegressionVerdict = {
  has_regression: null,
  regressions: 0,
  improvements: 0,
  lines: [],
};

/** Removing dead code is not a regression; losing this share of the files or functions may be. */
const SHRINK_PCT = 20;

/** A repository without code and test results has nothing that could get worse. */
export const isMeasured = (m: RegressionMetrics): boolean => m.test_count > 0 || m.script_count > 0;

interface Compared {
  readonly status: Change;
  readonly line?: string;
}

function tally(checks: readonly Compared[]): RegressionCheckResult {
  const lines: string[] = [];
  let regressions = 0;
  let improvements = 0;
  for (const r of checks) {
    if (r.line) lines.push(r.line);
    if (r.status === "regression") regressions++;
    else if (r.status === "improvement") improvements++;
  }
  return { regressions, improvements, lines };
}

export function compareRegressionMetrics(
  base: RegressionMetrics,
  curr: RegressionMetrics,
  thresholds: RegressionThresholds = DEFAULT_THRESHOLDS,
): RegressionCheckResult {
  // Without test results on both sides a pass rate of 0% would only mean "not measured".
  const tested = base.test_count > 0 && curr.test_count > 0;
  const checks: readonly Compared[] = [
    compareDirectional("Test Count", base.test_count, curr.test_count, "decrease", 0),
    tested
      ? comparePassRate(base.pass_rate, curr.pass_rate, thresholds.pass_rate_drop)
      : { status: "same", line: "? Pass Rate: not compared, there are no test results" },
    compareDirectional(
      "Total Lines",
      base.total_lines,
      curr.total_lines,
      "increase",
      thresholds.line_count_increase,
    ),
    compareDirectional(
      "Source Files",
      base.script_count,
      curr.script_count,
      "decrease",
      SHRINK_PCT,
    ),
    compareDirectional(
      "Function Count",
      base.function_count,
      curr.function_count,
      "decrease",
      SHRINK_PCT,
    ),
    compareSyntaxErrors(base.syntax_errors, curr.syntax_errors),
  ];
  return tally(checks);
}

function signedInt(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`;
}

function signedPct(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

function renderMarkdownReport(b: RegressionMetrics, c: RegressionMetrics): string {
  return [
    "# Regression Report",
    "",
    "## Deltas",
    "",
    "| Metric | Baseline | Current | Change |",
    "|--------|----------|---------|--------|",
    `| Test Count | ${b.test_count} | ${c.test_count} | ${signedInt(c.test_count - b.test_count)} |`,
    `| Pass Rate | ${b.pass_rate}% | ${c.pass_rate}% | ${signedPct(c.pass_rate - b.pass_rate)} |`,
    `| Total Lines | ${b.total_lines} | ${c.total_lines} | ${signedInt(c.total_lines - b.total_lines)} |`,
    `| Source files | ${b.script_count} | ${c.script_count} | ${signedInt(c.script_count - b.script_count)} |`,
    `| Functions | ${b.function_count} | ${c.function_count} | ${signedInt(c.function_count - b.function_count)} |`,
    `| Syntax Errors | ${b.syntax_errors} | ${c.syntax_errors} | ${signedInt(c.syntax_errors - b.syntax_errors)} |`,
  ].join("\n");
}

function renderTextReport(b: RegressionMetrics, c: RegressionMetrics): string {
  return [
    "▸ Regression Report",
    "",
    "Baseline",
    `  Timestamp:     ${b.timestamp}`,
    `  Test Count:    ${b.test_count}`,
    `  Pass Rate:     ${b.pass_rate}%`,
    `  Source files:  ${b.script_count}`,
    `  Total Lines:   ${b.total_lines}`,
    `  Functions:     ${b.function_count}`,
    `  Syntax Errors: ${b.syntax_errors}`,
    "",
    "Current",
    `  Timestamp:     ${c.timestamp}`,
    `  Test Count:    ${c.test_count}`,
    `  Pass Rate:     ${c.pass_rate}%`,
    `  Source files:  ${c.script_count}`,
    `  Total Lines:   ${c.total_lines}`,
    `  Functions:     ${c.function_count}`,
    `  Syntax Errors: ${c.syntax_errors}`,
  ].join("\n");
}

export function renderRegressionReport(
  baseline: RegressionMetrics,
  current: RegressionMetrics,
  format: RegressionReportFormat,
): string {
  if (format === "json") return JSON.stringify({ baseline, current }, null, 2);
  if (format === "markdown") return renderMarkdownReport(baseline, current);
  return renderTextReport(baseline, current);
}

export function renderRegressionHelp(): string {
  return [
    "shipwright regression — Detect regressions after merge",
    "",
    "USAGE",
    "  shipwright regression <command> [options]",
    "",
    "COMMANDS",
    "  baseline [--save]     Capture current metrics as baseline",
    "  check [--json]        Compare current state against saved baseline (exit 1 if regressions)",
    "  report [--json|--md]  Generate detailed regression report",
    "  history               Show baseline history (last 10)",
    "  help                  Show this help",
    "",
    "METRICS TRACKED",
    "  • Test count, from .claude/pipeline-artifacts/test-results.json (must not decrease)",
    "  • Test suite pass rate (must not drop >5% by default)",
    "  • Total source line count (must not increase >20% by default)",
    "  • Source file count (must not decrease >20%)",
    "  • Function count (must not decrease >20%)",
    "  • Bash syntax errors (must not increase)",
    "",
    "EXIT CODES",
    "  0  No regressions detected",
    "  1  Regressions found or error",
  ].join("\n");
}
