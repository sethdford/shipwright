// Metrics tab - success rate, duration, throughput, DORA, costs, stage performance

import { renderSVGBarChart } from "../components/charts/bar";
import { renderSVGDonut } from "../components/charts/donut";
import { renderDoraGrades } from "../components/charts/pipeline-rail";
import * as api from "../core/api";
import { animateValue, escapeHtml, fmtNum, formatDuration } from "../core/helpers";
import { store } from "../core/state";
import { STAGE_COLORS } from "../design/tokens";
import type { FleetState, MetricsData, View } from "../types/api";
import { renderFactoryEconomics } from "./factory-panels";
import {
  renderBottleneckAlert,
  renderCapacityForecast,
  renderContextEfficiency,
  renderCostBreakdown,
  renderCostTrend,
  renderDoraTrend,
  renderStagePerformance,
  renderThroughputTrend,
} from "./metrics-panels";

let lastSubFetchAt = 0;

function fetchMetrics(): void {
  lastSubFetchAt = 0;
  api
    .fetchMetricsHistory()
    .then((data) => { store.set("metricsCache", data); renderMetrics(data, true); })
    .catch((err) => {
      const el = document.getElementById("metrics-grid");
      if (el) el.innerHTML = `<div class="empty-state"><p>Failed to load metrics: ${escapeHtml(String(err))}</p></div>`;
    });
}

function refreshSubPanels(forceSubFetch: boolean): void {
  const now = Date.now();
  if (!forceSubFetch && now - lastSubFetchAt < 15000) return;
  lastSubFetchAt = now;
  if (document.getElementById("cost-breakdown-container")) renderCostBreakdown();
  if (document.getElementById("cost-trend-container")) renderCostTrend();
  if (document.getElementById("context-efficiency-container")) renderContextEfficiency();
  if (document.getElementById("dora-trend-container")) renderDoraTrend();
  if (document.getElementById("stage-performance-container")) renderStagePerformance();
  if (document.getElementById("bottleneck-alert-container")) renderBottleneckAlert();
  if (document.getElementById("throughput-trend-container")) renderThroughputTrend();
  if (document.getElementById("capacity-forecast-container")) renderCapacityForecast();
}

function renderMetrics(data: MetricsData, forceSubFetch = false): void {
  const firstRender = store.get("firstRender");
  const donutWrap = document.getElementById("metric-donut-wrap");
  if (donutWrap) donutWrap.innerHTML = renderSVGDonut(data.success_rate ?? 0);
  const avgDurEl = document.getElementById("metric-avg-duration");
  if (avgDurEl) avgDurEl.textContent = formatDuration(data.avg_duration_s);
  const tpEl = document.getElementById("metric-throughput");
  if (tpEl) tpEl.textContent = (data.throughput_per_hour ?? 0).toFixed(2);
  const totalCompleted = data.total_completed ?? 0;
  const totalFailed = data.total_failed ?? 0;
  const tcEl = document.getElementById("metric-total-completed");
  if (tcEl) {
    if (firstRender && totalCompleted > 0) animateValue(tcEl, 0, totalCompleted, 800, "");
    else tcEl.textContent = fmtNum(totalCompleted);
  }
  const failedEl = document.getElementById("metric-total-failed");
  if (failedEl) {
    failedEl.textContent = `${fmtNum(totalFailed)} failed`;
    failedEl.style.color = totalFailed > 0 ? "var(--rose)" : "";
  }
  renderFactoryEconomics(data.economics, document.getElementById("factory-economics-card"));
  renderStageBreakdown(data.stage_durations || {});
  renderDailyChart(data.daily_counts || []);
  const doraContainer = document.getElementById("dora-grades-container");
  if (doraContainer && data.dora_grades) {
    doraContainer.innerHTML = renderDoraGrades(data.dora_grades as unknown as Record<string, { grade: string; value: number; unit: string }>);
    doraContainer.style.display = "";
  } else if (doraContainer) {
    doraContainer.style.display = "none";
  }
  refreshSubPanels(forceSubFetch);
}

function renderStageBreakdown(stageDurations: Record<string, number>): void {
  const container = document.getElementById("stage-breakdown");
  if (!container) return;
  const keys = Object.keys(stageDurations);
  if (!keys.length) { container.innerHTML = '<div class="empty-state"><p>No data</p></div>'; return; }
  const maxVal = Math.max(1, ...keys.map((k) => stageDurations[k]));
  container.innerHTML = keys
    .map((stage, i) => {
      const val = stageDurations[stage];
      return (
        `<div class="stage-bar-row"><span class="stage-bar-label">${escapeHtml(stage)}</span>` +
        `<div class="stage-bar-track-h"><div class="stage-bar-fill-h ${STAGE_COLORS[i % STAGE_COLORS.length]}" style="width:${(val / maxVal) * 100}%"></div></div>` +
        `<span class="stage-bar-value">${formatDuration(val)}</span></div>`
      );
    })
    .join("");
}

function renderDailyChart(
  dailyCounts: Array<{ date: string; completed: number; failed: number }>,
): void {
  const container = document.getElementById("daily-chart");
  if (!container) return;
  container.innerHTML = dailyCounts?.length ? renderSVGBarChart(dailyCounts) : '<div class="empty-state"><p>No data</p></div>';
}

export const metricsView: View = {
  init() { fetchMetrics(); },
  render(_data: FleetState) {
    const cache = store.get("metricsCache");
    if (cache) renderMetrics(cache);
  },
  destroy() {},
};
