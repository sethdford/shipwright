import type { DaemonConfig } from "./daemon-config";
import type { DaemonMetricsReport } from "./daemon-metrics";

export interface Tuning {
  readonly config: DaemonConfig;
  /** What changed against the person's settings, for the log. */
  readonly changes: readonly string[];
  /** What only a person can decide. */
  readonly advice: readonly string[];
}

/** Fewer runs than this say nothing about how the work goes. */
const MIN_RUNS = 5;
const HOUR_S = 3600;
const FASTEST_POLL_S = 15;
/** These build without a plan and without a review. */
const LIGHT = new Set(["fast", "hotfix"]);

type Settings = Partial<DaemonConfig>;

function forFailures(config: DaemonConfig, failedPct: number): Settings {
  if (failedPct > 40) return { pipelineTemplate: "full" };
  const light = failedPct > 20 && LIGHT.has(config.pipelineTemplate);
  return light ? { pipelineTemplate: "autonomous" } : {};
}

function forLeadTime(config: DaemonConfig, leadS: number): Settings {
  if (leadS <= 2 * HOUR_S) return {};
  if (leadS <= 4 * HOUR_S) return { autoTemplate: true };
  return {
    autoTemplate: true,
    maxParallel: Math.max(config.maxParallel, Math.min(config.maxWorkers, config.maxParallel + 1)),
    pollInterval: Math.min(
      config.pollInterval,
      Math.max(FASTEST_POLL_S, Math.floor(config.pollInterval / 2)),
    ),
  };
}

function adviceFor({ dora }: DaemonMetricsReport): string[] {
  const advice: string[] = [];
  if (dora.deploy_frequency.value < 7)
    advice.push("less than one change a day ships: a template with a merge stage merges by itself");
  if (dora.mttr.avg_s > 2 * HOUR_S)
    advice.push("a failure takes over 2 hours to mend: a deploy with auto-rollback would help");
  return advice;
}

/**
 * The settings for the next cycles, by how the last week's runs went. Always worked out from what
 * the person wrote, so a change is never stacked on an earlier one and ends when the reason ends.
 */
export function tuneDaemon(config: DaemonConfig, report: DaemonMetricsReport | null): Tuning {
  if (!report || report.throughput.pipelines_completed < MIN_RUNS)
    return { config, changes: [], advice: [] };
  const { change_failure_rate: failed, cycle_time: lead } = report.dora;
  const settings = { ...forFailures(config, failed.pct), ...forLeadTime(config, lead.median_s) };
  const before: Readonly<Record<string, unknown>> = { ...config };
  const changes = Object.entries(settings)
    .filter(([name, value]) => before[name] !== value)
    .map(([name, value]) => `${name} ${before[name]} to ${value}`);
  return { config: { ...config, ...settings }, changes, advice: adviceFor(report) };
}
