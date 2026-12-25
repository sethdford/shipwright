// Overview tab - stats, pipelines, queue, activity, resources, cost, machines

import { renderPipelineSVG } from "../components/charts/pipeline-rail";
import { renderCostTicker } from "../components/header";
import * as api from "../core/api";
import { animateValue, escapeHtml, fmtNum, formatDuration, formatTime, getBadgeClass, getTypeShort, issueLabel, toIssue } from "../core/helpers";
import { switchTab } from "../core/router";
import { store } from "../core/state";
import { icon } from "../design/icons";
import type { FleetState, QueueItem, View } from "../types/api";
import { renderFactoryEconomics } from "./factory-panels";
import { fetchPipelineDetail } from "./pipelines";

let lastQueueDetailAt = 0;
let queueDetailCache: Array<Record<string, unknown>> | null = null;

function setCountValue(id: string, value: number, suffix: string, durationMs: number, firstRender: boolean): void {
  const el = document.getElementById(id);
  if (!el) return;
  if (firstRender && value > 0) animateValue(el, 0, value, durationMs, suffix);
  else el.textContent = fmtNum(value) + suffix;
}

function renderStats(data: FleetState): void {
  const d: Partial<FleetState["daemon"]> = data.daemon ?? {};
  const m: Partial<FleetState["metrics"]> = data.metrics ?? {};
  const firstRender = store.get("firstRender");
  const statusEl = document.getElementById("stat-status");
  const statusDot = document.getElementById("status-dot");
  if (statusEl && statusDot) {
    statusEl.textContent = d.paused ? "Paused" : d.running ? (d.pid ? `Running · PID ${d.pid}` : "Running") : "Stopped";
    statusEl.className = d.paused ? "stat-value status-amber" : d.running ? "stat-value status-green" : "stat-value";
    statusDot.className = d.paused ? "pulse-dot warn" : d.running ? "pulse-dot active" : "pulse-dot";
  }
  const active = data.pipelines?.length ?? 0;
  const max = d.maxParallel || 0;
  setCountValue("stat-active", active, ` / ${fmtNum(max)}`, 600, firstRender);
  const bar = document.getElementById("stat-active-bar");
  if (bar) bar.style.width = `${max > 0 ? Math.min((active / max) * 100, 100) : 0}%`;
  const queued = data.queue?.length ?? 0;
  const queueEl = document.getElementById("stat-queue");
  if (queueEl) {
    queueEl.textContent = fmtNum(queued);
    queueEl.className = queued > 0 ? "stat-value status-amber" : "stat-value status-green";
  }
  const queueSub = document.getElementById("stat-queue-sub");
  if (queueSub) queueSub.textContent = queued === 1 ? "issue waiting" : "issues waiting";
  setCountValue("stat-completed", m.completed ?? 0, "", 800, firstRender);
  const failed = m.failed ?? 0;
  const failedSub = document.getElementById("stat-failed-sub");
  if (failedSub) {
    failedSub.textContent = `${fmtNum(failed)} failed`;
    failedSub.className = failed > 0 ? "stat-subtitle failed-some" : "stat-subtitle failed-none";
  }
}

function renderOverviewPipelines(data: FleetState): void {
  const container = document.getElementById("active-pipelines");
  if (!container) return;
  const firstRender = store.get("firstRender");
  if (!data.pipelines?.length) {
    container.innerHTML = `<div class="empty-state">${icon("clock", 32)}<p>No active runs</p></div>`;
    return;
  }
  container.innerHTML = data.pipelines
    .map((p, idx) => {
      const maxIter = p.maxIterations || 20;
      const curIter = p.iteration || 0;
      const iterPct = maxIter > 0 ? Math.min((curIter / maxIter) * 100, 100) : 0;
      const linesText = p.linesWritten != null ? `${fmtNum(p.linesWritten)} lines` : "";
      const testsText = p.testsPassing === true ? '<span class="tests-pass">Tests \u2713</span>' : p.testsPassing === false ? '<span class="tests-fail">Tests \u2717</span>' : "";
      const meta = [linesText, testsText].filter(Boolean).join(" <span>\u00b7</span> ");
      const anim = firstRender ? ` style="animation-delay:${idx * 0.05}s"` : "";
      return (
        `<div class="pipeline-card" data-issue="${escapeHtml(String(p.issue))}"${anim}>` +
        `<div class="pipeline-header"><span class="pipeline-issue">${escapeHtml(issueLabel(p.issue))}</span>` +
        `<span class="pipeline-title">${escapeHtml(p.title)}</span><span class="pipeline-elapsed">${formatDuration(p.elapsed_s)}</span></div>` +
        `<div class="pipeline-svg-wrap">${renderPipelineSVG(p)}</div>` +
        `<div class="pipeline-iter"><span class="pipeline-iter-label">Iteration ${curIter}/${maxIter}</span>` +
        `<div class="iter-bar-track"><div class="iter-bar-fill" style="width:${iterPct}%"></div></div></div>` +
        `<div class="pipeline-meta">${meta}</div>` +
        (p.worktree ? `<div class="pipeline-worktree">WORKTREE: ${escapeHtml(p.worktree)}</div>` : "") +
        `</div>`
      );
    })
    .join("");
  container.querySelectorAll(".pipeline-card").forEach((card) => {
    card.addEventListener("click", () => {
      const issue = card.getAttribute("data-issue");
      if (issue) { switchTab("pipelines"); fetchPipelineDetail(toIssue(issue)); }
    });
  });
}

function renderQueueRow(q: QueueItem, i: number): string {
  const costEst = q.estimated_cost != null ? ` <span class="queue-cost-est">~$${q.estimated_cost.toFixed(2)}</span>` : "";
  return (
    `<div class="queue-row" data-queue-idx="${i}" data-issue="${escapeHtml(String(q.issue))}">` +
    `<span class="queue-issue">${escapeHtml(issueLabel(q.issue))}</span><span class="queue-title-text">${escapeHtml(q.title)}</span>` +
    `<span class="queue-score">${q.score != null ? q.score : "\u2014"}</span>${costEst}</div>` +
    `<div class="queue-scoring-detail" id="queue-detail-${i}" style="display:none">` +
    (q.factors ? renderScoringFactors(q.factors as unknown as Record<string, unknown>) : "") +
    `<div class="queue-triage-reasoning" id="queue-reasoning-${i}"></div></div>`
  );
}

function renderTriageReasoning(match: Record<string, unknown>): string {
  let html = "";
  if (match.triage_reason || match.reason) html += `<div class="triage-reason"><strong>Triage:</strong> ${escapeHtml(String(match.triage_reason || match.reason))}</div>`;
  if (match.complexity_estimate) html += `<div class="triage-detail"><strong>Complexity:</strong> ${escapeHtml(String(match.complexity_estimate))}</div>`;
  if (match.labels) html += `<div class="triage-detail"><strong>Labels:</strong> ${escapeHtml(String(match.labels))}</div>`;
  if (match.age_hours) html += `<div class="triage-detail"><strong>Age:</strong> ${Number(match.age_hours).toFixed(1)}h</div>`;
  return html;
}

function renderQueue(data: FleetState): void {
  const container = document.getElementById("queue-list");
  if (!container) return;
  if (!data.queue?.length) { container.innerHTML = '<div class="empty-state"><p>Queue clear</p></div>'; return; }
  container.innerHTML = data.queue.map(renderQueueRow).join("");
  const now = Date.now();
  if (!queueDetailCache || now - lastQueueDetailAt > 15000) {
    lastQueueDetailAt = now;
    api.fetchQueueDetailed().then((d) => { queueDetailCache = d.items || []; }).catch(() => {});
  }
  container.querySelectorAll(".queue-row").forEach((row) => {
    row.addEventListener("click", () => {
      const idx = row.getAttribute("data-queue-idx");
      const detail = document.getElementById(`queue-detail-${idx}`);
      if (!detail) return;
      const opening = detail.style.display === "none";
      detail.style.display = opening ? "" : "none";
      if (!opening || !queueDetailCache) return;
      const reasoningEl = document.getElementById(`queue-reasoning-${idx}`);
      const match = queueDetailCache.find((d) => String(d.issue) === row.getAttribute("data-issue"));
      if (reasoningEl && !reasoningEl.innerHTML && match) reasoningEl.innerHTML = renderTriageReasoning(match);
    });
  });
}

function renderScoringFactors(factors: Record<string, unknown>): string {
  const keys = ["complexity", "impact", "priority", "age", "dependency", "memory"];
  return (
    '<div class="scoring-factors">' +
    keys
      .map((k) => {
        const pct = Math.max(0, Math.min(100, Number(factors[k] ?? 0)));
        return (
          `<div class="scoring-factor-row"><span class="scoring-factor-label">${escapeHtml(k)}</span>` +
          `<div class="scoring-factor-track"><div class="scoring-factor-fill" style="width:${pct}%"></div></div>` +
          `<span class="scoring-factor-val">${pct}</span></div>`
        );
      })
      .join("") +
    "</div>"
  );
}

function renderOverviewActivity(data: FleetState): void {
  const container = document.getElementById("activity-feed");
  if (!container) return;
  if (!data.events?.length) { container.innerHTML = '<div class="empty-state"><p>Awaiting events...</p></div>'; return; }
  const skip = new Set(["ts", "type", "timestamp"]);
  container.innerHTML = data.events
    .slice(-10)
    .reverse()
    .map((ev) => {
      const typeRaw = String(ev.type || "unknown");
      const detail = Object.entries(ev).filter(([k]) => !skip.has(k)).map(([k, v]) => `${k}=${v}`).join(" ");
      return (
        `<div class="activity-row"><span class="activity-ts">${formatTime(ev.ts || ev.timestamp)}</span>` +
        `<span class="activity-badge ${getBadgeClass(typeRaw)}">${escapeHtml(getTypeShort(typeRaw))}</span>` +
        `<span class="activity-detail">${escapeHtml(detail)}</span></div>`
      );
    })
    .join("");
}

function setResourceBar(
  barId: string,
  infoId: string,
  active: number,
  max: number | null,
  label: string,
  fallback: string,
  cls = "resource-bar-fill",
): void {
  const bar = document.getElementById(barId);
  const info = document.getElementById(infoId);
  if (!bar || !info) return;
  if (max != null) {
    bar.style.width = `${max > 0 ? Math.min((active / max) * 100, 100) : 0}%`;
    bar.className = cls;
    info.textContent = label;
  } else {
    bar.style.width = "0%";
    info.textContent = fallback;
  }
}

function renderResources(data: FleetState): void {
  const s: Partial<FleetState["scale"]> = data.scale ?? {};
  const m: Partial<FleetState["metrics"]> = data.metrics ?? {};
  const active = data.pipelines?.length ?? 0;
  const cores = m.cpuCores || s.cpuCores || 0;
  const maxByCpu = s.maxByCpu ?? null;
  const maxByMem = s.maxByMem ?? null;
  const maxByBudget = s.maxByBudget ?? null;
  const memCls = maxByMem != null && maxByMem <= 1 ? "resource-bar-fill critical" : maxByMem != null && maxByMem <= 2 ? "resource-bar-fill warning" : "resource-bar-fill";
  const memGb = s.availMemGb != null ? ` (${s.availMemGb}GB free)` : "";
  setResourceBar("res-cpu-bar", "res-cpu-info", active, maxByCpu, `${maxByCpu} max (${cores} cores)`, "\u2014");
  setResourceBar("res-mem-bar", "res-mem-info", active, maxByMem, `${maxByMem} max${memGb}`, "\u2014", memCls);
  setResourceBar("res-budget-bar", "res-budget-info", active, maxByBudget, `${maxByBudget} max`, "unlimited");
  const constraintEl = document.getElementById("resource-constraint");
  if (!constraintEl) return;
  if (maxByMem != null && maxByCpu != null) {
    const minFactor = Math.min(maxByCpu || Infinity, maxByMem || Infinity, maxByBudget ?? Infinity);
    if (minFactor === maxByMem && maxByMem <= 2) constraintEl.innerHTML = '<span class="constraint-badge warning">MEM-BOUND</span>';
    else if (maxByBudget != null && minFactor === maxByBudget) constraintEl.innerHTML = '<span class="constraint-badge warning">BUDGET-BOUND</span>';
    else constraintEl.innerHTML = '<span class="constraint-badge nominal">NOMINAL</span>';
  } else {
    constraintEl.innerHTML = '<span class="constraint-badge nominal">NOMINAL</span>';
  }
}

function renderMachines(data: FleetState): void {
  const section = document.getElementById("machines-section");
  if (!section) return;
  const machines = data.machines || [];
  if (!machines.length) { section.style.display = "none"; return; }
  section.style.display = "";
  const grid = document.getElementById("machines-grid");
  if (!grid) return;
  grid.innerHTML = machines
    .map((m) => {
      const cls = m.status === "online" ? "machine-online" : m.status === "degraded" ? "machine-degraded" : "machine-offline";
      return (
        `<div class="machine-card ${cls}">` +
        `<div class="machine-card-header"><span class="machine-name">${escapeHtml(m.name)}</span><span class="machine-status-dot"></span></div>` +
        `<div class="machine-card-body"><span class="machine-host">${escapeHtml(m.host)}</span><span class="machine-workers">${m.active_workers}/${m.max_workers} workers</span></div></div>`
      );
    })
    .join("");
}

export const overviewView: View = {
  init() {},
  render(data: FleetState) {
    renderStats(data);
    renderFactoryEconomics(data.economics, document.getElementById("factory-economics-strip"));
    renderOverviewPipelines(data);
    renderQueue(data);
    renderOverviewActivity(data);
    renderResources(data);
    renderCostTicker(data);
    renderMachines(data);
  },
  destroy() {},
};
