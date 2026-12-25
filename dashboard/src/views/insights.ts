// Insights tab - failure patterns, patrol findings, decision log, failure heatmap

import * as api from "../core/api";
import { escapeHtml, formatTime, issueLabel } from "../core/helpers";
import { store } from "../core/state";
import { icon } from "../design/icons";
import type { Decision, FailurePattern, FleetState, HeatmapData, InsightsData, PatrolFinding, View } from "../types/api";
import { loadAuditLogInto } from "./factory-panels";

function fetchInsightsData(): void {
  const cache = store.get("insightsCache");
  if (cache) { renderInsightsTab(cache); return; }
  const panel = document.getElementById("panel-insights");
  if (panel) panel.innerHTML = '<div class="empty-state"><p>Loading insights...</p></div>';
  void Promise.all([
    api.fetchPatterns().then((d) => d.patterns || []).catch(() => []),
    api.fetchDecisions().then((d) => d.decisions || []).catch(() => []),
    api.fetchPatrol().then((d) => d.findings || []).catch(() => []),
    api.fetchHeatmap().catch(() => null),
    api.fetchGlobalLearnings().then((d) => d.learnings || []).catch(() => []),
  ]).then(([patterns, decisions, patrol, heatmap, globalLearnings]) => {
    const results: InsightsData = { patterns, decisions, patrol, heatmap, globalLearnings };
    store.set("insightsCache", results);
    renderInsightsTab(results);
  });
}

function renderInsightsTab(data: InsightsData): void {
  const panel = document.getElementById("panel-insights");
  if (!panel) return;

  let html = '<div class="insights-grid">';
  html +=
    `<div class="insights-section"><div class="section-header"><h3>${icon("lightbulb", 18)} Failure Patterns</h3></div>` +
    `<div id="failure-patterns-content">${renderFailurePatterns(data.patterns || [])}</div></div>`;
  html +=
    `<div class="insights-section"><div class="section-header"><h3>${icon("shield-alert", 18)} Patrol Findings</h3></div>` +
    `<div id="patrol-findings-content">${renderPatrolFindings(data.patrol || [])}</div></div>`;
  html +=
    `<div class="insights-section insights-full-width"><div class="section-header"><h3>${icon("git-branch", 18)} Decision Log</h3></div>` +
    `<div id="decision-log-content">${renderDecisionLog(data.decisions || [])}</div></div>`;
  html +=
    `<div class="insights-section insights-full-width"><div class="section-header"><h3>${icon("bar-chart-3", 18)} Failure Heatmap</h3></div>` +
    `<div id="failure-heatmap-content">${renderFailureHeatmap(data.heatmap)}</div></div>`;
  html +=
    `<div class="insights-section insights-full-width"><div class="section-header"><h3>${icon("brain", 18)} Global Learnings</h3></div>` +
    `<div id="global-learnings-content">${renderGlobalLearnings(data.globalLearnings || [])}</div></div>`;
  html +=
    `<div class="insights-section insights-full-width"><div class="section-header"><h3>${icon("clipboard-list", 18)} Audit Log</h3></div>` +
    `<div id="audit-log-content"><div class="empty-state"><p>Loading...</p></div></div></div>`;
  html += "</div>";
  panel.innerHTML = html;
  loadAuditLogInto("audit-log-content");
}

function renderFailurePatterns(patterns: FailurePattern[]): string {
  if (!patterns.length)
    return '<div class="empty-state"><p>No failure patterns recorded</p></div>';
  const sorted = [...patterns].sort(
    (a, b) => (b.frequency || b.count || 0) - (a.frequency || a.count || 0),
  );
  let html = "";
  for (const p of sorted) {
    const freq = p.frequency || p.count || 0;
    html +=
      `<div class="pattern-card"><div class="pattern-card-header">` +
      `<span class="pattern-desc">${escapeHtml(p.description || p.pattern || "")}</span>` +
      `<span class="pattern-freq-badge">${freq}x</span></div>`;
    if (p.root_cause)
      html += `<div class="pattern-detail"><span class="pattern-label">Root cause:</span> ${escapeHtml(p.root_cause)}</div>`;
    if (p.fix || p.suggested_fix)
      html += `<div class="pattern-detail pattern-fix"><span class="pattern-label">Fix:</span> ${escapeHtml(p.fix || p.suggested_fix || "")}</div>`;
    html += "</div>";
  }
  return html;
}

function renderPatrolFindings(findings: PatrolFinding[]): string {
  if (!findings.length)
    return '<div class="empty-state"><p>No patrol findings</p></div>';
  let html = "";
  for (const f of findings) {
    const severity = (f.severity || "low").toLowerCase();
    html +=
      `<div class="patrol-card"><div class="patrol-card-header">` +
      `<span class="patrol-severity-badge severity-${escapeHtml(severity)}">${escapeHtml(severity.toUpperCase())}</span>` +
      `<span class="patrol-type">${escapeHtml(f.check || f.type || f.category || "")}</span></div>` +
      `<div class="patrol-desc">${escapeHtml(f.title || f.description || f.message || "")}</div>` +
      (f.file ? `<div class="patrol-file">${escapeHtml(f.file)}</div>` : "") +
      "</div>";
  }
  return html;
}

function renderDecisionLog(decisions: Decision[]): string {
  if (!decisions.length)
    return '<div class="empty-state"><p>No decisions logged</p></div>';
  let html = '<div class="decision-list">';
  for (const d of decisions) {
    html +=
      `<div class="decision-row">` +
      `<span class="decision-ts">${formatTime(d.timestamp || d.ts)}</span>` +
      `<span class="decision-action">${escapeHtml(d.action || d.decision || "")}</span>` +
      `<span class="decision-outcome">${escapeHtml(d.outcome || d.result || "")}</span>` +
      (d.issue ? `<span class="decision-issue">${escapeHtml(issueLabel(d.issue))}</span>` : "") +
      "</div>";
  }
  html += "</div>";
  return html;
}

function renderGlobalLearnings(
  learnings: Array<Record<string, unknown>>,
): string {
  if (!learnings.length)
    return '<div class="empty-state"><p>No global learnings yet. Agents accumulate learnings across pipelines.</p></div>';
  let html = '<div class="learnings-list">';
  for (const l of learnings) {
    const category = String(l.category || l.type || "general");
    const content = String(l.content || l.description || l.learning || "");
    const source = l.source
      ? `<span class="learning-source">${escapeHtml(String(l.source))}</span>`
      : "";
    const ts = l.timestamp || l.ts;
    const time = ts
      ? `<span class="learning-time">${formatTime(String(ts))}</span>`
      : "";
    html +=
      `<div class="learning-card">` +
      `<div class="learning-header"><span class="learning-category">${escapeHtml(category)}</span>${source}${time}</div>` +
      `<div class="learning-content">${escapeHtml(content)}</div></div>`;
  }
  html += "</div>";
  return html;
}

function buildHeatmapRow(
  stage: string,
  days: string[],
  row: Record<string, number> | undefined,
  maxCount: number,
): string {
  let out = `<div class="heatmap-stage-label">${escapeHtml(stage)}</div>`;
  for (const d of days) {
    const count = row?.[d] || 0;
    const bgColor = count === 0 ? "transparent" : `rgba(244, 63, 94, ${(0.2 + (count / maxCount) * 0.8).toFixed(2)})`;
    out += `<div class="heatmap-cell" style="background:${bgColor}" title="${escapeHtml(stage)} ${escapeHtml(d)}: ${count} failures">${count > 0 ? count : ""}</div>`;
  }
  return out;
}

function renderFailureHeatmap(data: HeatmapData | null): string {
  const heatmap = data?.heatmap;
  const stages = heatmap ? Object.keys(heatmap) : [];
  if (!heatmap || stages.length === 0) return '<div class="empty-state"><p>No heatmap data</p></div>';
  const days = Array.from(new Set(stages.flatMap((s) => Object.keys(heatmap[s])))).sort();
  if (days.length === 0) return '<div class="empty-state"><p>No heatmap data</p></div>';
  const maxCount = Math.max(1, ...stages.flatMap((s) => days.map((d) => heatmap[s]?.[d] || 0)));
  const header = days
    .map((d) => {
      const p = d.split("-");
      return `<div class="heatmap-day-label">${escapeHtml(p.length >= 3 ? `${p[1]}/${p[2]}` : d)}</div>`;
    })
    .join("");
  const body = stages.map((s) => buildHeatmapRow(s, days, heatmap[s], maxCount)).join("");
  return `<div class="heatmap-grid" style="grid-template-columns: 100px repeat(${days.length}, 1fr)"><div class="heatmap-corner"></div>${header}${body}</div>`;
}

let lastRenderedInsights: InsightsData | null = null;

export const insightsView: View = {
  init() {
    lastRenderedInsights = null;
    fetchInsightsData();
  },
  render(_data: FleetState) {
    const cache = store.get("insightsCache");
    if (cache && cache !== lastRenderedInsights) {
      lastRenderedInsights = cache;
      renderInsightsTab(cache);
    }
  },
  destroy() {
    lastRenderedInsights = null;
  },
};
