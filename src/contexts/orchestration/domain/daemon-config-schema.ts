import { z } from "zod";

export const RawDaemonConfigSchema = z
  .object({
    watch_label: z.string().optional(),
    poll_interval: z.number().positive().optional(),
    max_parallel: z.number().int().positive().optional(),
    issue_limit: z.number().int().positive().optional(),
    pipeline_template: z.string().optional(),
    skip_gates: z.boolean().optional(),
    model: z.string().optional(),
    effort_level: z.string().optional(),
    fallback_model: z.string().optional(),
    base_branch: z.string().optional(),
    on_success: z
      .object({
        remove_label: z.string().optional(),
        add_label: z.string().optional(),
        close_issue: z.boolean().optional(),
      })
      .optional(),
    on_failure: z
      .object({
        add_label: z.string().optional(),
        comment_log_lines: z.number().int().nonnegative().optional(),
      })
      .optional(),
    notifications: z.object({ slack_webhook: z.string().nullable().optional() }).optional(),
    health: z
      .object({
        stale_timeout_s: z.number().int().positive().optional(),
        heartbeat_timeout_s: z.number().int().positive().optional(),
        progress_based: z.boolean().optional(),
        stale_checks_before_warn: z.number().int().positive().optional(),
        stale_checks_before_kill: z.number().int().positive().optional(),
        hard_limit_s: z.number().int().nonnegative().optional(),
        checkpoint_enabled: z.boolean().optional(),
      })
      .optional(),
    priority_labels: z.string().optional(),
    alerts: z
      .object({
        degradation_window: z.number().int().positive().optional(),
        cfr_threshold: z.number().min(0).max(100).optional(),
        success_threshold: z.number().min(0).max(100).optional(),
      })
      .optional(),
    patrol: z
      .object({
        interval: z.number().int().positive().optional(),
        max_issues: z.number().int().nonnegative().optional(),
        label: z.string().optional(),
        auto_watch: z.boolean().optional(),
        checks: z
          .object({
            recurring_failures: z
              .object({ threshold: z.number().int().positive().optional() })
              .optional(),
            dora_degradation: z.object({ enabled: z.boolean().optional() }).optional(),
            untested_scripts: z.object({ enabled: z.boolean().optional() }).optional(),
            retry_exhaustion: z
              .object({
                enabled: z.boolean().optional(),
                threshold: z.number().int().positive().optional(),
              })
              .optional(),
          })
          .optional(),
      })
      .optional(),
    auto_template: z.boolean().optional(),
    template_map: z.record(z.string(), z.string()).optional(),
    max_retries: z.number().int().nonnegative().optional(),
    retry_escalation: z.boolean().optional(),
    self_optimize: z.boolean().optional(),
    optimize_interval: z.number().int().positive().optional(),
    priority_lane: z.boolean().optional(),
    priority_lane_labels: z.string().optional(),
    priority_lane_max: z.number().int().nonnegative().optional(),
    watch_mode: z.enum(["repo", "org"]).optional(),
    org: z.string().nullable().optional(),
    repo_filter: z.string().nullable().optional(),
    auto_scale: z.boolean().optional(),
    auto_scale_interval: z.number().int().positive().optional(),
    max_workers: z.number().int().positive().optional(),
    min_workers: z.number().int().positive().optional(),
    worker_mem_gb: z.number().positive().optional(),
    estimated_cost_per_job_usd: z.number().positive().optional(),
    dashboard_url: z.string().nullable().optional(),
    intelligence: z
      .object({ adaptive_enabled: z.union([z.boolean(), z.literal("auto")]).optional() })
      .optional(),
    sandbox: z
      .object({
        mode: z.enum(["off", "auto", "bwrap", "docker", "podman"]).optional(),
        image: z.string().optional(),
        strict: z.boolean().optional(),
      })
      .optional(),
  })
  .passthrough();

export type RawDaemonConfig = z.infer<typeof RawDaemonConfigSchema>;

export const DEFAULT_CONFIG_TEMPLATE: Readonly<Record<string, unknown>> = {
  watch_label: "shipwright",
  poll_interval: 60,
  max_parallel: 2,
  pipeline_template: "autonomous",
  skip_gates: true,
  model: "opus",
  base_branch: "main",
  on_success: { remove_label: "shipwright", add_label: "pipeline/complete", close_issue: false },
  on_failure: { add_label: "pipeline/failed", comment_log_lines: 50 },
  notifications: { slack_webhook: null },
  health: { stale_timeout_s: 1800 },
  priority_labels: "urgent,p0,high,p1,normal,p2,low,p3",
  alerts: { degradation_window: 5, cfr_threshold: 30, success_threshold: 50 },
  patrol: {
    interval: 3600,
    max_issues: 5,
    label: "auto-patrol",
    auto_watch: false,
    checks: {
      recurring_failures: { enabled: true, threshold: 3 },
      dora_degradation: { enabled: true },
      untested_scripts: { enabled: true },
      retry_exhaustion: { enabled: true, threshold: 2 },
    },
  },
  auto_template: false,
  template_map: { "hotfix|incident": "hotfix", security: "enterprise" },
  max_retries: 2,
  retry_escalation: true,
  self_optimize: false,
  optimize_interval: 10,
  priority_lane: false,
  priority_lane_labels: "hotfix,incident,p0,urgent",
  priority_lane_max: 1,
  watch_mode: "repo",
  org: null,
  repo_filter: null,
  auto_scale: false,
  auto_scale_interval: 5,
  max_workers: 8,
  min_workers: 1,
  worker_mem_gb: 4,
  estimated_cost_per_job_usd: 5.0,
};
