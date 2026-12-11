import type { FleetMetricsSummary } from "./fleet";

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
].join("\n");

export function renderFleetHelp(version: string): string {
  return `\n━━━ shipwright fleet v${version} ━━━\n${FLEET_HELP_BODY}`;
}

export function renderFleetStatus(
  version: string,
  nowIso: string,
  rows: readonly FleetStatusRow[],
): string {
  const runningCount = rows.filter((r) => r.running).length;
  const lines = [
    "",
    `━━━ shipwright fleet v${version} — dashboard ━━━`,
    `  ${nowIso}`,
    "",
    `  ${"REPO".padEnd(20)} ${"STATUS".padEnd(10)} ${"ACTIVE".padEnd(10)} ${"QUEUED".padEnd(10)} ${"DONE".padEnd(10)} ${"LAST POLL".padEnd(20)}`,
    "  ────────────────────────────────────────────────────────────────────────────────",
  ];
  for (const r of rows) {
    const icon = r.running ? "●" : "○";
    const statusText = r.running ? "running" : "stopped";
    lines.push(
      `  ${icon} ${r.repo.padEnd(19)} ${statusText.padEnd(10)} ${r.active.padEnd(10)} ${r.queued.padEnd(10)} ${r.done.padEnd(10)} ${r.lastPoll.padEnd(20)}`,
    );
  }
  lines.push("");
  lines.push(
    `  Total: ${rows.length} repos  ${runningCount} running  ${rows.length - runningCount} stopped`,
  );
  lines.push("");
  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push("");
  return lines.join("\n");
}

export function renderFleetMetricsJson(summary: FleetMetricsSummary): string {
  const repos: Record<string, unknown> = {};
  for (const r of summary.rows) {
    repos[r.repo] = {
      completed: r.completed,
      successes: r.successes,
      failures: r.failures,
      deploy_freq_per_week: r.deployFreqPerWeek,
      change_failure_rate_pct: r.changeFailureRatePct,
    };
  }
  return JSON.stringify(
    {
      period: `${summary.periodDays}d`,
      repos,
      aggregate: {
        completed: summary.aggregate.completed,
        successes: summary.aggregate.successes,
        failures: summary.aggregate.failures,
      },
    },
    null,
    2,
  );
}

export function renderFleetMetricsHuman(summary: FleetMetricsSummary, nowIso: string): string {
  const lines = [
    "",
    "━━━ Fleet Metrics ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    `  Period: last ${summary.periodDays} day(s)    ${nowIso}`,
    "",
    "  PER-REPO BREAKDOWN",
    `  ${"REPO".padEnd(20)} ${"DONE".padStart(8)} ${"PASS".padStart(8)} ${"FAIL".padStart(8)} ${"FREQ/wk".padStart(12)} ${"CFR".padStart(8)}`,
    "  ──────────────────────────────────────────────────────────────────────",
  ];
  for (const r of summary.rows) {
    lines.push(
      `  ${r.repo.padEnd(20)} ${String(r.completed).padStart(8)} ${String(r.successes).padStart(8)} ${String(r.failures).padStart(8)} ${r.deployFreqPerWeek.toFixed(1).padStart(12)} ${`${r.changeFailureRatePct.toFixed(1)}%`.padStart(8)}`,
    );
  }
  lines.push("  ──────────────────────────────────────────────────────────────────────");
  lines.push(
    `  ${"TOTAL".padEnd(20)} ${String(summary.aggregate.completed).padStart(8)} ${String(summary.aggregate.successes).padStart(8)} ${String(summary.aggregate.failures).padStart(8)} ${summary.aggregate.deployFreqPerWeek.toFixed(1).padStart(12)} ${`${summary.aggregate.changeFailureRatePct.toFixed(1)}%`.padStart(8)}`,
  );
  lines.push("");
  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push("");
  return lines.join("\n");
}
