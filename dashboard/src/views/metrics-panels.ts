// Secondary metrics panels (cost breakdown, context efficiency, DORA/stage/throughput trends)
import { renderSparkline, renderSVGLineChart } from "../components/charts/sparkline";
import * as api from "../core/api";
import { escapeHtml, fmtNum, formatDuration, issueLabel } from "../core/helpers";
import { store } from "../core/state";
import { STAGE_HEX } from "../design/tokens";
import type { ContextEfficiency, CostBreakdown } from "../types/api";

const MODEL_COLORS: Record<string, string> = { opus: "#7c3aed", sonnet: "#00d4ff", haiku: "#4ade80" };

function renderBarSection(title: string, map: Record<string, number>, colorOf: (k: string) => string): string {
  const keys = Object.keys(map);
  const maxVal = Math.max(1, ...keys.map((k) => map[k]));
  const rows = keys
    .map((k) => {
      const val = map[k];
      return (
        `<div class="cost-bar-row"><span class="cost-bar-label">${escapeHtml(k)}</span>` +
        `<div class="cost-bar-track-h"><div class="cost-bar-fill-h" style="width:${(val / maxVal) * 100}%;background:${colorOf(k)}"></div></div>` +
        `<span class="cost-bar-value">$${val.toFixed(2)}</span></div>`
      );
    })
    .join("");
  return `<div class="cost-section"><div class="cost-section-label">${title}</div>${rows}</div>`;
}

function buildCostBreakdownHtml(data: CostBreakdown): string {
  let html = "";
  if (data.by_model) html += renderBarSection("COST BY MODEL", data.by_model, (m) => MODEL_COLORS[m.toLowerCase()] || "#5a6d8a");
  if (data.by_stage) html += renderBarSection("COST BY STAGE", data.by_stage, (s) => (STAGE_HEX as Record<string, string>)[s] || "#5a6d8a");
  if (data.by_issue?.length) {
    const rows = [...data.by_issue]
      .sort((a, b) => (b.cost || 0) - (a.cost || 0))
      .map((item) => `<tr><td>${escapeHtml(issueLabel(item.issue))}</td><td>$${(item.cost || 0).toFixed(2)}</td></tr>`)
      .join("");
    html += `<div class="cost-section"><div class="cost-section-label">COST PER ISSUE</div><table class="cost-issue-table"><thead><tr><th>Issue</th><th>Cost</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  if (data.budget != null && data.spent != null) {
    const pct = data.budget > 0 ? Math.min((data.spent / data.budget) * 100, 100) : 0;
    const cls = pct >= 80 ? "cost-over" : pct >= 60 ? "cost-warn" : "cost-ok";
    html +=
      `<div class="cost-section"><div class="cost-section-label">BUDGET UTILIZATION</div>` +
      `<div class="budget-util-bar"><div class="cost-bar-track"><div class="cost-bar-fill ${cls}" style="width:${pct.toFixed(0)}%"></div></div>` +
      `<span class="budget-util-text">$${data.spent.toFixed(2)} / $${data.budget.toFixed(2)} (${pct.toFixed(0)}%)</span></div></div>`;
  }
  return html || '<div class="empty-state"><p>No cost data</p></div>';
}

export function renderCostBreakdown(): void {
  const container = document.getElementById("cost-breakdown-container");
  if (!container) return;
  api
    .fetchCostBreakdown()
    .then((data) => { store.set("costBreakdownCache", data); container.innerHTML = buildCostBreakdownHtml(data); })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

export function renderCostTrend(): void {
  const container = document.getElementById("cost-trend-container");
  if (!container) return;
  api
    .fetchCostTrend()
    .then((data) => {
      const points = data.points || [];
      container.innerHTML = points.length ? renderSVGLineChart(points, "cost", "#00d4ff", 300, 100) : '<div class="empty-state"><p>No trend data</p></div>';
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

function buildContextEfficiencyHtml(data: ContextEfficiency): string {
  const utilPct = Math.min(data.avg_utilization, 100);
  const utilClass = utilPct >= 90 ? "ctx-eff-high" : utilPct >= 60 ? "ctx-eff-mid" : "ctx-eff-low";
  const trimPct = Math.min(data.avg_trim_ratio, 100);
  const savedK = Math.round(data.total_discarded_chars / 1000);
  const totalK = Math.round(data.total_raw_chars / 1000);
  return (
    '<span class="metric-label">CONTEXT EFFICIENCY</span><div class="ctx-eff-grid">' +
    `<div class="ctx-eff-card"><span class="ctx-eff-card-label">Context Window Used</span><div class="ctx-eff-gauge"><div class="ctx-eff-gauge-fill ${utilClass}" style="width:${utilPct.toFixed(0)}%"></div></div><span class="ctx-eff-value">${data.avg_utilization.toFixed(1)}%</span></div>` +
    `<div class="ctx-eff-card"><span class="ctx-eff-card-label">Avg Trim Ratio</span><div class="ctx-eff-gauge"><div class="ctx-eff-gauge-fill ctx-eff-trim" style="width:${trimPct.toFixed(0)}%"></div></div><span class="ctx-eff-value">${data.avg_trim_ratio.toFixed(1)}%</span></div>` +
    `<div class="ctx-eff-card"><span class="ctx-eff-card-label">Chars Discarded</span><span class="ctx-eff-big">${fmtNum(savedK)}K</span><span class="ctx-eff-sub">of ${fmtNum(totalK)}K of prompts and test output</span></div>` +
    `<div class="ctx-eff-card"><span class="ctx-eff-card-label">Trim Events</span><span class="ctx-eff-big">${data.trim_events}</span><span class="ctx-eff-sub">of ${data.total_iterations} iterations</span></div>` +
    "</div>"
  );
}

export function renderContextEfficiency(): void {
  const container = document.getElementById("context-efficiency-container");
  if (!container) return;
  api
    .fetchContextEfficiency()
    .then((data) => {
      container.innerHTML = data.total_iterations
        ? buildContextEfficiencyHtml(data)
        : '<div class="empty-state"><p>No context efficiency data</p></div>';
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

export function renderDoraTrend(): void {
  const container = document.getElementById("dora-trend-container");
  if (!container) return;
  const metrics = [
    { key: "deploy_freq", label: "Deploy Freq", color: "#00d4ff" },
    { key: "lead_time", label: "Lead Time", color: "#0066ff" },
    { key: "cfr", label: "Change Fail Rate", color: "#f43f5e" },
    { key: "mttr", label: "MTTR", color: "#4ade80" },
    { key: "rework_rate", label: "Rework Rate", color: "#f59e0b" },
  ];
  api
    .fetchDoraTrend()
    .then((data) => {
      const cards = metrics
        .map((m) => {
          const pts = data[m.key] || [];
          const chart = pts.length ? renderSparkline(pts as Array<number | { value: number }>, m.color, 120, 30) : '<span class="dora-trend-empty">\u2014</span>';
          return `<div class="dora-trend-card"><span class="dora-trend-label">${escapeHtml(m.label)}</span>${chart}</div>`;
        })
        .join("");
      container.innerHTML = `<div class="dora-trend-grid">${cards}</div>`;
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

export function renderStagePerformance(): void {
  const container = document.getElementById("stage-performance-container");
  if (!container) return;
  api
    .fetchStagePerformance()
    .then((data) => {
      const stages = data.stages || [];
      if (!stages.length) { container.innerHTML = '<div class="empty-state"><p>No stage performance data</p></div>'; return; }
      const rows = stages
        .map((s) => {
          const arrow =
            s.trend_pct == null ? "" : s.trend_pct > 5 ? `<span class="trend-up">\u2191 ${s.trend_pct.toFixed(0)}%</span>` : s.trend_pct < -5 ? `<span class="trend-down">\u2193 ${Math.abs(s.trend_pct).toFixed(0)}%</span>` : '<span class="trend-flat">\u2192</span>';
          return `<tr><td>${escapeHtml(s.name || s.stage || "")}</td><td>${formatDuration(s.avg_s)}</td><td>${formatDuration(s.min_s)}</td><td>${formatDuration(s.max_s)}</td><td>${s.count || 0}</td><td>${arrow}</td></tr>`;
        })
        .join("");
      container.innerHTML = `<table class="stage-perf-table"><thead><tr><th>Stage</th><th>Avg</th><th>Min</th><th>Max</th><th>Count</th><th>Trend</th></tr></thead><tbody>${rows}</tbody></table>`;
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

export function renderBottleneckAlert(): void {
  const container = document.getElementById("bottleneck-alert-container");
  if (!container) return;
  api
    .fetchBottlenecks()
    .then((data) => {
      const items = (data.bottlenecks || []).filter((b) => b.impact !== "low");
      container.innerHTML = items
        .map((b) => {
          const msg = `${escapeHtml(b.stage || "Unknown")} stage averages ${formatDuration(b.avgDuration)} (${escapeHtml(b.impact)} impact)`;
          const sug = b.suggestion ? `<div class="bottleneck-suggestion">${escapeHtml(b.suggestion)}</div>` : "";
          return `<div class="bottleneck-alert"><span class="bottleneck-icon">\u26A0</span><span class="bottleneck-msg">${msg}</span>${sug}</div>`;
        })
        .join("");
    })
    .catch(() => { container.innerHTML = ""; });
}

export function renderThroughputTrend(): void {
  const container = document.getElementById("throughput-trend-container");
  if (!container) return;
  api
    .fetchThroughputTrend()
    .then((data) => {
      const points = data.points || [];
      container.innerHTML = points.length ? renderSVGLineChart(points, "throughput", "#4ade80", 300, 100) : '<div class="empty-state"><p>No throughput data</p></div>';
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

export function renderCapacityForecast(): void {
  const container = document.getElementById("capacity-forecast-container");
  if (!container) return;
  api
    .fetchCapacity()
    .then((data) => {
      if (!data.rate && !data.queue_clear_hours) { container.innerHTML = '<div class="empty-state"><p>No capacity data</p></div>'; return; }
      const rate = data.rate != null ? data.rate.toFixed(1) : "?";
      const clear = data.queue_clear_hours != null ? data.queue_clear_hours.toFixed(1) : "?";
      container.innerHTML = `<div class="capacity-forecast"><span class="capacity-text">At current rate (${rate}/hr), queue will clear in <strong>${clear} hours</strong></span></div>`;
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}
