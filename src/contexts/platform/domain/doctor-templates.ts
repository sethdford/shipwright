/** Default config templates and help text for `shipwright doctor`. */

export const DEFAULT_DAEMON_CONFIG_JSON = `${JSON.stringify(
  {
    max_parallel: 2,
    auto_scale: false,
    max_workers: 8,
    min_workers: 1,
    auto_scale_interval: 5,
    worker_mem_gb: 4,
    estimated_cost_per_job_usd: 5.0,
    auto_template: false,
    max_retries: 2,
    priority_lane: false,
    self_optimize: false,
    intelligence: {
      enabled: "auto",
      composer_enabled: "auto",
      prediction_enabled: true,
      cache_ttl_seconds: 3600,
      adversarial_enabled: false,
      simulation_enabled: false,
      architecture_enabled: false,
      ab_test_ratio: 0.2,
      anomaly_threshold: 3.0,
    },
  },
  null,
  2,
)}\n`;

export const DEFAULT_SETTINGS_JSON = `${JSON.stringify(
  {
    hooks: {
      "pre-tool-use": ".claude/hooks/pre-tool-use.sh",
      "post-tool-use": ".claude/hooks/post-tool-use.sh",
      "session-started": ".claude/hooks/session-started.sh",
    },
  },
  null,
  2,
)}\n`;

export const DEFAULT_BUDGET_JSON = `${JSON.stringify(
  {
    daily_limit_usd: 10.0,
    reset_hour_utc: 0,
    enabled: true,
  },
  null,
  2,
)}\n`;

export function renderDoctorHelp(version: string): string {
  return [
    `Shipwright — Doctor v${version}`,
    "",
    "USAGE",
    "  shipwright doctor [options]",
    "",
    "OPTIONS",
    "  --fix                   Auto-fix missing directories, configs, permissions, and hooks",
    "  --fix-dry               Show what --fix would change without modifying files",
    "  --intelligence          Run only the intelligence feature checks",
    "  --skip-platform-scan    Skip automatic platform hygiene scan",
    "  --version, -V           Print doctor version",
    "  --help, -h              Show this help",
    "",
  ].join("\n");
}
