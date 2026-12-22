import { byCodeUnit } from "../../../shared/kernel/order";

/** Pure differential behavior verifier domain (`shipwright diff-verify`, F1). */

export interface ProbeRunOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface DiffCompareOptions {
  readonly ignoreWhitespace: boolean;
  readonly ignoreJsonKeys: readonly string[];
  readonly maxSlowdownPct: number;
}

export interface DiffVerifyArgs {
  readonly baseRef: string;
  readonly probeCmd: readonly string[];
  readonly ignoreWhitespace: boolean;
  readonly ignoreJsonKeys: readonly string[];
  readonly maxSlowdownPct: number;
  readonly timeoutMs: number;
  readonly json: boolean;
  readonly help: boolean;
}

export interface DiffVerifyReport {
  readonly schema: 1;
  readonly generatedAt: string;
  readonly baseRef: string;
  readonly probeCmd: readonly string[];
  readonly verdict: "equivalent" | "behavioral_change" | "regression";
  readonly exitCodeChanged: boolean;
  readonly stdoutChanged: boolean;
  readonly stderrChanged: boolean;
  readonly latencyDeltaPct: number;
  readonly latencyRegressed: boolean;
  readonly base: { readonly exitCode: number; readonly durationMs: number };
  readonly head: { readonly exitCode: number; readonly durationMs: number };
  readonly differences: readonly string[];
}

export function parseDiffVerifyArgs(args: readonly string[]): DiffVerifyArgs {
  let baseRef = "HEAD";
  let probeCmd: string[] = [];
  let ignoreWhitespace = false;
  let ignoreJsonKeys: string[] = ["ts", "timestamp", "generatedAt", "durationMs"];
  let maxSlowdownPct = 200;
  let timeoutMs = 15_000;
  let json = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--ignore-whitespace") ignoreWhitespace = true;
    else if (a === "--base" && args[i + 1]) baseRef = args[++i] ?? "HEAD";
    else if (a === "--ignore-json-keys" && args[i + 1]) {
      ignoreJsonKeys = (args[++i] ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
    } else if (a === "--max-slowdown-pct" && args[i + 1]) {
      maxSlowdownPct = Math.max(0, Number.parseInt(args[++i] ?? "200", 10) || 200);
    } else if (a === "--timeout-ms" && args[i + 1]) {
      timeoutMs = Math.max(500, Number.parseInt(args[++i] ?? "15000", 10) || 15_000);
    } else if (a === "--") {
      probeCmd = args.slice(i + 1).filter(Boolean);
      break;
    }
  }
  return {
    baseRef,
    probeCmd,
    ignoreWhitespace,
    ignoreJsonKeys,
    maxSlowdownPct,
    timeoutMs,
    json,
    help,
  };
}

function stripJsonKeys(value: unknown, drop: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => stripJsonKeys(v, drop));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(byCodeUnit)) {
      if (drop.has(key)) continue;
      out[key] = stripJsonKeys((value as Record<string, unknown>)[key], drop);
    }
    return out;
  }
  return value;
}

export function normalizeOutput(text: string, opts: DiffCompareOptions): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(stripJsonKeys(parsed, new Set(opts.ignoreJsonKeys)));
    } catch {
      // Not valid JSON; compare as text
    }
  }
  return opts.ignoreWhitespace ? trimmed.replace(/\s+/g, " ") : text;
}

function computeDifferences(
  base: ProbeRunOutput,
  head: ProbeRunOutput,
  options: DiffCompareOptions,
) {
  const differences: string[] = [];
  const exitCodeChanged = base.exitCode !== head.exitCode;
  if (exitCodeChanged) {
    differences.push(`exit code changed: base=${base.exitCode} -> head=${head.exitCode}`);
  }
  const baseOut = normalizeOutput(base.stdout, options);
  const headOut = normalizeOutput(head.stdout, options);
  const stdoutChanged = baseOut !== headOut;
  if (stdoutChanged) {
    differences.push(`stdout diverged (base ${baseOut.length}B vs head ${headOut.length}B)`);
  }
  const baseErr = normalizeOutput(base.stderr, options);
  const headErr = normalizeOutput(head.stderr, options);
  const stderrChanged = baseErr !== headErr;
  if (stderrChanged) {
    differences.push(`stderr diverged (base ${baseErr.length}B vs head ${headErr.length}B)`);
  }
  const latencyDeltaPct = Math.round(
    ((head.durationMs - base.durationMs) / Math.max(1, base.durationMs)) * 100,
  );
  const latencyRegressed = head.durationMs >= 50 && latencyDeltaPct > options.maxSlowdownPct;
  if (latencyRegressed) {
    differences.push(
      `latency regressed +${latencyDeltaPct}% (base ${base.durationMs}ms -> head ${head.durationMs}ms)`,
    );
  }
  return {
    differences,
    exitCodeChanged,
    stdoutChanged,
    stderrChanged,
    latencyDeltaPct,
    latencyRegressed,
  };
}

export function compareProbeRuns(
  base: ProbeRunOutput,
  head: ProbeRunOutput,
  meta: {
    readonly generatedAt: string;
    readonly baseRef: string;
    readonly probeCmd: readonly string[];
    readonly options: DiffCompareOptions;
  },
): DiffVerifyReport {
  const d = computeDifferences(base, head, meta.options);
  const regressed =
    (base.exitCode === 0 && head.exitCode !== 0) || head.timedOut || d.latencyRegressed;
  const otherwise = d.differences.length > 0 ? "behavioral_change" : "equivalent";
  const verdict = regressed ? "regression" : otherwise;
  return {
    schema: 1,
    generatedAt: meta.generatedAt,
    baseRef: meta.baseRef,
    probeCmd: meta.probeCmd,
    verdict,
    ...d,
    base: { exitCode: base.exitCode, durationMs: base.durationMs },
    head: { exitCode: head.exitCode, durationMs: head.durationMs },
  };
}

function iconFor(report: DiffVerifyReport) {
  if (report.verdict === "equivalent") return "✓";
  if (report.verdict === "behavioral_change") return "⚠";
  return "✗";
}

export function renderDiffVerifyReport(report: DiffVerifyReport): string {
  const icon = iconFor(report);
  const lines = [
    "",
    "━━━ Shipwright Differential Behavior Prover ━━━",
    `  Verdict:   ${icon} ${report.verdict.toUpperCase()}`,
    `  Probe:     ${report.probeCmd.join(" ")}`,
    `  Base (${report.baseRef}): exit=${report.base.exitCode} (${report.base.durationMs}ms)`,
    `  Head:      exit=${report.head.exitCode} (${report.head.durationMs}ms · delta ${report.latencyDeltaPct >= 0 ? "+" : ""}${report.latencyDeltaPct}%)`,
  ];
  if (report.differences.length > 0) {
    lines.push("", "  DIFFERENCES:");
    for (const d of report.differences) lines.push(`    • ${d}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderDiffVerifyHelp(): string {
  return [
    "shipwright diff-verify — Compare probe behavior between base ref and current head",
    "",
    "USAGE",
    "  shipwright diff-verify [--base REF] [--ignore-whitespace] [--ignore-json-keys k1,k2] [--json] -- <probe-cmd...>",
    "",
  ].join("\n");
}
