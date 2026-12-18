/** Renderers for `shipwright fleet` CLI output. */
import type { FleetMetricsReport } from "./fleet-metrics";

export interface FleetStatusRow {
  readonly repo: string;
  readonly running: boolean;
  readonly active: string;
  readonly queued: string;
  readonly done: string;
  readonly lastPoll: string;
}

const FLEET_HELP_BODY = [
  "",
  "USAGE",
  "  shipwright fleet <command> [options]",
  "",
  "COMMANDS",
  "  start                              Start daemons for all configured repos",
  "  stop                               Stop all fleet daemons",
  "  status                             Show fleet dashboard",
  "  metrics  [--period N] [--json]     Aggregate DORA metrics across repos",
  "  discover --org <name> [options]    Auto-discover repos from GitHub org",
  "  init                               Generate fleet-config.json",
  "  help                               Show this help",
  "",
  "OPTIONS",
  "  --config <path>   Path to fleet-config.json (default: .claude/fleet-config.json)",
  "",
  "EXAMPLES",
  "  shipwright fleet init                           # Generate config",
  "  shipwright fleet discover --org myorg           # Auto-discover repos",
  "  shipwright fleet start                          # Start all daemons",
  "  shipwright fleet start --config my-fleet.json   # Custom config",
  "  shipwright fleet status                         # Fleet dashboard",
  "  shipwright fleet metrics --period 30            # 30-day aggregate",
  "  shipwright fleet stop                           # Stop everything",
  "",
  "CONFIG FILE  (.claude/fleet-config.json)",
  "  {",
  '    "repos": [',
  '      { "path": "/path/to/api", "template": "autonomous", "max_parallel": 2 },',
  '      { "path": "/path/to/web", "template": "standard" }',
  "    ],",
  '    "defaults": {',
  '      "watch_label": "ready-to-build",',
  '      "pipeline_template": "autonomous",',
  '      "max_parallel": 2,',
  '      "model": "opus"',
  "    },",
  '    "shared_events": true',
  "  }",
  "",
];

export function renderFleetHelp(version: string): string {
  return ["", `━━━ shipwright fleet v${version} ━━━`, ...FLEET_HELP_BODY].join("\n");
}

export function renderFleetStatusTable(rows: readonly FleetStatusRow[]): string {
  const lines = [
    `  ${"REPO".padEnd(20)} ${"STATUS".padEnd(10)} ${"ACTIVE".padEnd(10)} ${"QUEUED".padEnd(10)} ${"DONE".padEnd(10)} LAST POLL`,
    "  ────────────────────────────────────────────────────────────────────────────────",
  ];
  let running = 0;
  for (const r of rows) {
    if (r.running) running++;
    const statusText = r.running ? "running" : "stopped";
    lines.push(
      `  ● ${r.repo.padEnd(19)} ${statusText.padEnd(10)} ${r.active.padEnd(10)} ${r.queued.padEnd(10)} ${r.done.padEnd(10)} ${r.lastPoll}`,
    );
  }
  lines.push(
    "",
    `  Total: ${rows.length} repos  ${running} running  ${rows.length - running} stopped`,
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  );
  return lines.join("\n");
}

export function renderFleetMetricsJson(report: FleetMetricsReport): string {
  return JSON.stringify(
    { period: report.period, repos: report.repos, aggregate: report.aggregate },
    null,
    2,
  );
}

export function renderFleetMetricsTable(report: FleetMetricsReport, nowIso: string): string {
  const lines = [
    "",
    "━━━ Fleet Metrics ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    `  Period: last ${report.periodDays} day(s)    ${nowIso}`,
    "",
    "  PER-REPO BREAKDOWN",
    `  ${"REPO".padEnd(20)} ${"DONE".padStart(8)} ${"PASS".padStart(8)} ${"FAIL".padStart(8)} ${"FREQ/wk".padStart(12)} ${"CFR".padStart(8)}`,
    "  ──────────────────────────────────────────────────────────────────────",
  ];
  for (const [repo, m] of Object.entries(report.repos)) {
    lines.push(
      `  ${repo.padEnd(20)} ${String(m.completed).padStart(8)} ${String(m.successes).padStart(8)} ${String(m.failures).padStart(8)} ${m.deploy_freq_per_week.toFixed(1).padStart(12)} ${m.change_failure_rate_pct.toFixed(1).padStart(7)}%`,
    );
  }
  const agg = report.aggregate;
  const gFreq =
    report.periodDays > 0 ? (agg.successes / (report.periodDays / 7)).toFixed(1) : "0.0";
  const gCfr = agg.completed > 0 ? ((agg.failures / agg.completed) * 100).toFixed(1) : "0.0";
  lines.push(
    "  ──────────────────────────────────────────────────────────────────────",
    `  ${"TOTAL".padEnd(20)} ${String(agg.completed).padStart(8)} ${String(agg.successes).padStart(8)} ${String(agg.failures).padStart(8)} ${gFreq.padStart(12)} ${gCfr.padStart(7)}%`,
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  );
  return lines.join("\n");
}
