import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  DEFAULT_CONFIG_TEMPLATE,
  type RawDaemonConfig,
  RawDaemonConfigSchema,
} from "./daemon-config-schema";

export const DEFAULT_CONFIG_PATH = ".claude/daemon-config.json";

export interface DaemonConfig {
  readonly watchLabel: string;
  readonly pollInterval: number;
  readonly maxParallel: number;
  readonly issueLimit: number;
  readonly pipelineTemplate: string;
  readonly skipGates: boolean;
  readonly model: string;
  readonly effortLevel: string;
  readonly fallbackModel: string;
  readonly baseBranch: string;
  readonly onSuccess: {
    readonly removeLabel: string;
    readonly addLabel: string;
    readonly closeIssue: boolean;
  };
  readonly onFailure: { readonly addLabel: string; readonly commentLogLines: number };
  readonly slackWebhook: string;
  readonly health: {
    readonly staleTimeoutS: number;
    readonly heartbeatTimeoutS: number;
    readonly progressBased: boolean;
    readonly staleChecksBeforeWarn: number;
    readonly staleChecksBeforeKill: number;
    readonly hardLimitS: number;
    readonly checkpointEnabled: boolean;
  };
  readonly priorityLabels: readonly string[];
  readonly alerts: {
    readonly degradationWindow: number;
    readonly cfrThreshold: number;
    readonly successThreshold: number;
  };
  readonly patrol: {
    readonly interval: number;
    readonly maxIssues: number;
    readonly label: string;
    readonly autoWatch: boolean;
    readonly failuresThreshold: number;
    readonly doraEnabled: boolean;
    readonly untestedEnabled: boolean;
    readonly retryEnabled: boolean;
    readonly retryThreshold: number;
  };
  readonly autoTemplate: boolean;
  readonly templateMap: Readonly<Record<string, string>>;
  readonly maxRetries: number;
  readonly retryEscalation: boolean;
  /** Usage-limit pauses allowed before the daemon stops for an operator (#119). */
  readonly usageLimitMaxResumes: number;
  /** Pause length when a usage-limit message gives no reset time. */
  readonly usageLimitFallbackS: number;
  readonly selfOptimize: boolean;
  readonly optimizeInterval: number;
  readonly priorityLane: boolean;
  readonly priorityLaneLabels: readonly string[];
  readonly priorityLaneMax: number;
  readonly watchMode: "repo" | "org";
  readonly org: string;
  readonly repoFilter: string;
  readonly autoScale: boolean;
  readonly autoScaleInterval: number;
  readonly maxWorkers: number;
  readonly minWorkers: number;
  readonly workerMemGb: number;
  readonly estCostPerJobUsd: number;
  readonly dashboardUrl: string;
  readonly adaptiveThresholds: boolean;
}

export const DEFAULT_DAEMON_CONFIG: DaemonConfig = {
  watchLabel: "shipwright",
  pollInterval: 60,
  maxParallel: 2,
  issueLimit: 100,
  pipelineTemplate: "autonomous",
  skipGates: true,
  model: "opus",
  effortLevel: "",
  fallbackModel: "sonnet",
  baseBranch: "main",
  onSuccess: { removeLabel: "shipwright", addLabel: "pipeline/complete", closeIssue: false },
  onFailure: { addLabel: "pipeline/failed", commentLogLines: 50 },
  slackWebhook: "",
  health: {
    staleTimeoutS: 1800,
    heartbeatTimeoutS: 120,
    progressBased: true,
    staleChecksBeforeWarn: 20,
    staleChecksBeforeKill: 120,
    hardLimitS: 21600,
    checkpointEnabled: true,
  },
  priorityLabels: ["urgent", "p0", "high", "p1", "normal", "p2", "low", "p3"],
  alerts: { degradationWindow: 5, cfrThreshold: 30, successThreshold: 50 },
  patrol: {
    interval: 3600,
    maxIssues: 5,
    label: "auto-patrol",
    autoWatch: false,
    failuresThreshold: 3,
    doraEnabled: true,
    untestedEnabled: true,
    retryEnabled: true,
    retryThreshold: 2,
  },
  autoTemplate: false,
  templateMap: { "hotfix|incident": "hotfix", security: "enterprise" },
  maxRetries: 2,
  retryEscalation: true,
  usageLimitMaxResumes: 20,
  usageLimitFallbackS: 1800,
  selfOptimize: false,
  optimizeInterval: 10,
  priorityLane: false,
  priorityLaneLabels: ["hotfix", "incident", "p0", "urgent"],
  priorityLaneMax: 1,
  watchMode: "repo",
  org: "",
  repoFilter: "",
  autoScale: false,
  autoScaleInterval: 5,
  maxWorkers: 8,
  minWorkers: 1,
  workerMemGb: 4,
  estCostPerJobUsd: 5.0,
  dashboardUrl: "http://localhost:8767",
  adaptiveThresholds: false,
};

/** No reset time in the message: wait twelve polls, and never less than 30 minutes. */
export const usageLimitFallbackFor = (pollIntervalS: number): number =>
  Math.max(pollIntervalS * 12, 1800);

const splitCsv = (raw: string | undefined, fallback: readonly string[]): readonly string[] => {
  if (!raw) return fallback;
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : fallback;
};

function mergeCoreConfig(raw: RawDaemonConfig, d: DaemonConfig): Partial<DaemonConfig> {
  const autoTemplate = raw.auto_template ?? d.autoTemplate;
  const selfOptimize = raw.self_optimize ?? d.selfOptimize;
  const pollInterval = raw.poll_interval ?? d.pollInterval;
  return {
    watchLabel: raw.watch_label ?? d.watchLabel,
    pollInterval,
    maxParallel: raw.max_parallel ?? d.maxParallel,
    issueLimit: raw.issue_limit ?? d.issueLimit,
    pipelineTemplate: raw.pipeline_template ?? d.pipelineTemplate,
    skipGates: raw.skip_gates ?? d.skipGates,
    model: raw.model ?? d.model,
    effortLevel: raw.effort_level ?? d.effortLevel,
    fallbackModel: raw.fallback_model ?? d.fallbackModel,
    baseBranch: raw.base_branch ?? d.baseBranch,
    autoTemplate,
    selfOptimize: autoTemplate && !selfOptimize ? true : selfOptimize,
    templateMap: raw.template_map ?? d.templateMap,
    maxRetries: raw.max_retries ?? d.maxRetries,
    retryEscalation: raw.retry_escalation ?? d.retryEscalation,
    usageLimitMaxResumes: raw.usage_limit_max_resumes ?? d.usageLimitMaxResumes,
    usageLimitFallbackS: raw.usage_limit_fallback_s ?? usageLimitFallbackFor(pollInterval),
    optimizeInterval: raw.optimize_interval ?? d.optimizeInterval,
  };
}

function mergeNestedConfig(raw: RawDaemonConfig, d: DaemonConfig): Partial<DaemonConfig> {
  return {
    onSuccess: {
      removeLabel: raw.on_success?.remove_label ?? d.onSuccess.removeLabel,
      addLabel: raw.on_success?.add_label ?? d.onSuccess.addLabel,
      closeIssue: raw.on_success?.close_issue ?? d.onSuccess.closeIssue,
    },
    onFailure: {
      addLabel: raw.on_failure?.add_label ?? d.onFailure.addLabel,
      commentLogLines: raw.on_failure?.comment_log_lines ?? d.onFailure.commentLogLines,
    },
    slackWebhook: raw.notifications?.slack_webhook ?? d.slackWebhook,
    health: {
      staleTimeoutS: raw.health?.stale_timeout_s ?? d.health.staleTimeoutS,
      heartbeatTimeoutS: raw.health?.heartbeat_timeout_s ?? d.health.heartbeatTimeoutS,
      progressBased: raw.health?.progress_based ?? d.health.progressBased,
      staleChecksBeforeWarn: raw.health?.stale_checks_before_warn ?? d.health.staleChecksBeforeWarn,
      staleChecksBeforeKill: raw.health?.stale_checks_before_kill ?? d.health.staleChecksBeforeKill,
      hardLimitS: raw.health?.hard_limit_s ?? d.health.hardLimitS,
      checkpointEnabled: raw.health?.checkpoint_enabled ?? d.health.checkpointEnabled,
    },
    alerts: {
      degradationWindow: raw.alerts?.degradation_window ?? d.alerts.degradationWindow,
      cfrThreshold: raw.alerts?.cfr_threshold ?? d.alerts.cfrThreshold,
      successThreshold: raw.alerts?.success_threshold ?? d.alerts.successThreshold,
    },
  };
}

function mergePatrolAndScale(raw: RawDaemonConfig, d: DaemonConfig): Partial<DaemonConfig> {
  const ch = raw.patrol?.checks;
  return {
    priorityLabels: splitCsv(raw.priority_labels, d.priorityLabels),
    patrol: {
      interval: raw.patrol?.interval ?? d.patrol.interval,
      maxIssues: raw.patrol?.max_issues ?? d.patrol.maxIssues,
      label: raw.patrol?.label ?? d.patrol.label,
      autoWatch: raw.patrol?.auto_watch ?? d.patrol.autoWatch,
      failuresThreshold: ch?.recurring_failures?.threshold ?? d.patrol.failuresThreshold,
      doraEnabled: ch?.dora_degradation?.enabled ?? d.patrol.doraEnabled,
      untestedEnabled: ch?.untested_scripts?.enabled ?? d.patrol.untestedEnabled,
      retryEnabled: ch?.retry_exhaustion?.enabled ?? d.patrol.retryEnabled,
      retryThreshold: ch?.retry_exhaustion?.threshold ?? d.patrol.retryThreshold,
    },
    priorityLane: raw.priority_lane ?? d.priorityLane,
    priorityLaneLabels: splitCsv(raw.priority_lane_labels, d.priorityLaneLabels),
    priorityLaneMax: raw.priority_lane_max ?? d.priorityLaneMax,
    watchMode: raw.watch_mode ?? d.watchMode,
    org: raw.org ?? d.org,
    repoFilter: raw.repo_filter ?? d.repoFilter,
    autoScale: raw.auto_scale ?? d.autoScale,
    autoScaleInterval: raw.auto_scale_interval ?? d.autoScaleInterval,
    maxWorkers: raw.max_workers ?? d.maxWorkers,
    minWorkers: raw.min_workers ?? d.minWorkers,
    workerMemGb: raw.worker_mem_gb ?? d.workerMemGb,
    estCostPerJobUsd: raw.estimated_cost_per_job_usd ?? d.estCostPerJobUsd,
    dashboardUrl: raw.dashboard_url ?? d.dashboardUrl,
    adaptiveThresholds: raw.intelligence?.adaptive_enabled === true,
  };
}

/** Parses raw JSON config into a typed `DaemonConfig`, applying defaults and auto-enable rules. */
export function parseDaemonConfig(input: unknown): Result<DaemonConfig, string> {
  const parsed = RawDaemonConfigSchema.safeParse(input);
  if (!parsed.success) return err(`invalid daemon config: ${parsed.error.message}`);
  const d = DEFAULT_DAEMON_CONFIG;
  return ok({
    ...d,
    ...mergeCoreConfig(parsed.data, d),
    ...mergeNestedConfig(parsed.data, d),
    ...mergePatrolAndScale(parsed.data, d),
  });
}

/** Renders the default `.claude/daemon-config.json` produced by `shipwright daemon init`. */
export function renderDefaultDaemonConfigJson(): string {
  return `${JSON.stringify(DEFAULT_CONFIG_TEMPLATE, null, 2)}\n`;
}
