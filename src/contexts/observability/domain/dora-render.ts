import {
  type AiMetrics,
  classifyDoraBand,
  type DoraMetricKey,
  type DoraPeriodMetrics,
  type DxMetrics,
  doraTrendArrow,
} from "./dora";

export interface DoraTrendRow {
  readonly dayLabel: string;
  readonly metrics: DoraPeriodMetrics;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatUtcWeekday(epochSec: number): string {
  const day = new Date(epochSec * 1000).getUTCDay();
  return WEEKDAYS[day] ?? "Day";
}

function formatMttr(hours: number): string {
  if (hours >= 24) return `${(hours / 24).toFixed(1)} days`;
  return `${hours.toFixed(1)} hours`;
}

function pctDelta(current: number, previous: number): string {
  if (previous === 0) return "+0.0";
  const pct = ((current - previous) / previous) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}`;
}

/** Zero runs, or no recovery to time, is missing data; it must not read as "Elite". */
function bandOf(metric: DoraMetricKey, value: number, samples: number): string {
  return samples > 0 ? classifyDoraBand(metric, value) : "No data";
}

export function renderDoraDashboard(
  current: DoraPeriodMetrics,
  previous: DoraPeriodMetrics,
): string {
  const dfBand = bandOf("deploy_frequency", current.deployFreq, current.total);
  const ctBand = bandOf("lead_time", current.cycleTimeHours, current.cycleTimeHours);
  const cfrBand = bandOf("cfr", current.cfr, current.total);
  const mttrBand = bandOf("mttr", current.mttrHours, current.mttrHours);
  const reworkBand = bandOf("rework_rate", current.reworkRate, current.total);
  const dfTrend = doraTrendArrow(current.deployFreq, previous.deployFreq, "deploy_frequency");
  const ctTrend = doraTrendArrow(current.cycleTimeHours, previous.cycleTimeHours, "lead_time");
  const cfrTrend = doraTrendArrow(current.cfr, previous.cfr, "cfr");
  const mttrTrend = doraTrendArrow(current.mttrHours, previous.mttrHours, "mttr");
  const reworkTrend = doraTrendArrow(current.reworkRate, previous.reworkRate, "rework_rate");
  return [
    "▸ Shipwright DORA Metrics Dashboard",
    "",
    "CORE DORA METRICS (Last 7 days vs previous 7 days)",
    "",
    `  Deploy Frequency     ${current.deployFreq.toFixed(2).padStart(6)} /week  ${dfTrend}         [${(current.deployFreq - previous.deployFreq).toFixed(1)}%]  (Band: ${dfBand})`,
    `  Lead Time            ${current.cycleTimeHours.toFixed(2).padStart(6)} hours ${ctTrend}         [${(current.cycleTimeHours - previous.cycleTimeHours).toFixed(1)}h]  (Band: ${ctBand})`,
    `  Change Failure Rate  ${current.cfr.toFixed(1).padStart(6)} %     ${cfrTrend}         [${(current.cfr - previous.cfr).toFixed(1)}pp]  (Band: ${cfrBand})`,
    `  MTTR                 ${formatMttr(current.mttrHours).padStart(12)}  ${mttrTrend}         [prev: ${previous.mttrHours.toFixed(1)}h]  (Band: ${mttrBand})`,
    `  Rework Rate (DORA 5) ${current.reworkRate.toFixed(1).padStart(6)} %     ${reworkTrend}         [${(current.reworkRate - previous.reworkRate).toFixed(1)}pp]  (Band: ${reworkBand})`,
    "",
    `✓ Computed from ${current.total} pipeline runs in the last 7 days`,
  ].join("\n");
}

const percent = (value: number | null) =>
  value === null ? " no data" : `${value.toFixed(1).padStart(6)} %`;

const dollars = (usd: number | null): string => (usd === null ? "no data" : `$${usd.toFixed(2)}`);

export function renderDxMetrics(dx: DxMetrics, hasEvents: boolean): string {
  const header = ["▸ Developer Experience (DX) Metrics", ""];
  if (!hasEvents) {
    return [...header, "⚠ No events found. Run pipelines to generate metrics."].join("\n");
  }
  return [
    ...header,
    `  First-Time Pass Rate     ${percent(dx.totalRuns > 0 ? dx.ftpRate : null)}`,
    `  Avg Iterations to Pass   ${(dx.avgIterations?.toFixed(2) ?? "no data").padStart(6)}`,
    `  Cost per Issue           ${dollars(dx.totalRuns > 0 ? dx.costPerIssue : null)}`,
    `  Total Pipeline Runs      ${String(dx.totalRuns).padStart(6)}`,
    "",
  ].join("\n");
}

export function renderAiMetrics(ai: AiMetrics, hasEvents: boolean): string {
  const header = ["▸ AI Performance Metrics", ""];
  if (!hasEvents) {
    return [...header, "⚠ No events found. Run pipelines to generate metrics."].join("\n");
  }
  return [
    ...header,
    `  Cache Hit Rate           ${percent(ai.cacheHitRate)}  (${ai.cacheTotal} input tokens)`,
    `  Prediction Accuracy      ${percent(ai.predictionAccuracy)}  (${ai.totalPredictions} predictions)`,
    `  Model Routing Savings    ${dollars(ai.modelRoutingSavings)}`,
    "",
  ].join("\n");
}

export function renderDoraTrends(
  days: number,
  rows: readonly DoraTrendRow[],
  hasEvents: boolean,
): string {
  const header = [`▸ Shipwright Metrics Trends (Last ${days} Days)`, ""];
  if (!hasEvents) {
    return [...header, "⚠ No events found. Run pipelines to generate metrics."].join("\n");
  }
  const lines = [
    ...header,
    "  Day  Deployments  Cycle Time  CFR  MTTR",
    "  ─────────────────────────────────────────────",
    ...rows.map(
      (r) =>
        `  ${r.dayLabel.padEnd(3)}   ${r.metrics.total}          ${r.metrics.cycleTimeHours.toFixed(1)}h         ${r.metrics.cfr.toFixed(1)}%  ${r.metrics.mttrHours.toFixed(1)}h`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function renderDoraComparison(
  currentDays: number,
  previousDays: number,
  current: DoraPeriodMetrics,
  previous: DoraPeriodMetrics,
): string {
  const cfrDiff = current.cfr - previous.cfr;
  const cfrSign = `${cfrDiff >= 0 ? "+" : ""}${cfrDiff.toFixed(1)}`;
  return [
    "▸ Period Comparison Analysis",
    "",
    `  Current (last ${currentDays} days) vs Previous (${previousDays} days)`,
    "",
    `  Deploy Frequency     ${previous.deployFreq.toFixed(2).padStart(6)}  →  ${current.deployFreq.toFixed(2).padStart(6)} /week  (${pctDelta(current.deployFreq, previous.deployFreq)}%)`,
    `  Lead Time            ${previous.cycleTimeHours.toFixed(2).padStart(6)}  →  ${current.cycleTimeHours.toFixed(2).padStart(6)} hours  (${pctDelta(current.cycleTimeHours, previous.cycleTimeHours)}%)`,
    `  Change Failure Rate  ${previous.cfr.toFixed(1).padStart(6)}%  →  ${current.cfr.toFixed(1).padStart(6)}%      (${cfrSign} pp)`,
    `  MTTR                 ${previous.mttrHours.toFixed(1).padStart(6)}  →  ${current.mttrHours.toFixed(1).padStart(6)} hours  (${pctDelta(current.mttrHours, previous.mttrHours)}%)`,
    "",
  ].join("\n");
}

export function renderDoraExport(
  current: DoraPeriodMetrics,
  previous: DoraPeriodMetrics,
  nowIso: string,
): string {
  const mapPeriod = (m: DoraPeriodMetrics) => ({
    deploy_freq: m.deployFreq,
    cycle_time: m.cycleTimeHours,
    cfr: m.cfr,
    mttr: m.mttrHours,
    rework_rate: m.reworkRate,
    total_runs: m.total,
  });
  return JSON.stringify(
    {
      timestamp: nowIso,
      current_period: mapPeriod(current),
      previous_period: mapPeriod(previous),
    },
    null,
    2,
  );
}
