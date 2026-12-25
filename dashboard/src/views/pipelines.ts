// Pipelines tab - table, filters, detail panel, artifact viewer

import { renderPipelineSVG } from "../components/charts/pipeline-rail";
import { updateBulkToolbar } from "../components/modal";
import * as api from "../core/api";
import { escapeHtml, formatDuration, issueLabel, toIssue } from "../core/helpers";
import { store } from "../core/state";
import { STAGE_SHORT } from "../design/tokens";
import type { FleetState, IssueRef, PipelineDetail, View, WaitingRun } from "../types/api";
import {
  checkApprovalGate,
  loadQualityGates,
  renderArtifactViewer,
  renderGitHubStatus,
  setupArtifactTabs,
} from "./pipelines-detail";

interface PipelineRow {
  issue: IssueRef;
  title: string;
  status: string;
  stage: string;
  elapsed_s: number | null;
  branch: string;
}

let localPipelineDetail: PipelineDetail | null = null;

function setupPipelineFilters(): void {
  const bar = document.getElementById("pipeline-filters");
  if (bar && !bar.dataset.wired) {
    bar.dataset.wired = "1";
    bar.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        store.set("pipelineFilter", chip.getAttribute("data-filter") || "all");
        bar.querySelectorAll(".filter-chip").forEach((s) => { s.classList.remove("active"); });
        chip.classList.add("active");
        const data = store.get("fleetState");
        if (data) renderPipelinesTab(data);
      });
    });
  }
  const closeBtn = document.getElementById("detail-panel-close");
  if (closeBtn && !closeBtn.dataset.wired) {
    closeBtn.dataset.wired = "1";
    closeBtn.addEventListener("click", closePipelineDetail);
  }
}

const stageName = (stage: string): string => (STAGE_SHORT as Record<string, string>)[stage] || stage || "\u2014";

const waitingRows = (waiting: readonly WaitingRun[]): PipelineRow[] =>
  waiting.map(({ issue, title, stage, requested_at }) => ({
    ...{ issue, title, status: "waiting", stage: stageName(stage), branch: "" },
    elapsed_s: Math.max(0, Math.round((Date.now() - Date.parse(requested_at)) / 1000)),
  }));

function collectPipelineRows(data: FleetState): PipelineRow[] {
  const rows: PipelineRow[] = (data.pipelines || []).map((p) => ({
    issue: p.issue,
    title: p.title || "",
    status: "active",
    stage: stageName(p.stage),
    elapsed_s: p.elapsed_s,
    branch: p.worktree || "",
  }));
  rows.push(...waitingRows(data.waiting ?? []).filter((w) => !rows.some((r) => r.issue === w.issue)));
  const seen = new Set(rows.map((r) => r.issue));
  const events = data.events || [];
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (!ev.issue || seen.has(ev.issue)) continue;
    const typeRaw = String(ev.type || "");
    // The end of a stage is not the end of its run.
    if (!/^pipeline[._](completed|failed)$/.test(typeRaw)) continue;
    const st = typeRaw.endsWith("failed") || ev.result === "failure" ? "failed" : "completed";
    rows.push({
      issue: ev.issue,
      title: ev.issueTitle || ev.title || "",
      status: st,
      stage: st === "completed" ? "DONE" : "FAIL",
      elapsed_s: ev.duration_s ?? null,
      branch: "",
    });
    seen.add(ev.issue);
  }
  return rows;
}

function wirePipelineTableHandlers(tbody: HTMLElement): void {
  tbody.querySelectorAll(".pipeline-checkbox").forEach((cb) => {
    cb.addEventListener("change", (e) => {
      e.stopPropagation();
      const el = e.target as HTMLInputElement;
      const iss = el.getAttribute("data-issue") || "";
      const issues = { ...store.get("selectedIssues") };
      if (el.checked) issues[iss] = true;
      else delete issues[iss];
      store.set("selectedIssues", issues);
      updateBulkToolbar();
    });
    cb.addEventListener("click", (e) => e.stopPropagation());
  });
  const selectAll = document.getElementById("pipeline-select-all") as HTMLInputElement | null;
  if (selectAll && !selectAll.dataset.wired) {
    selectAll.dataset.wired = "1";
    selectAll.addEventListener("change", () => {
      const tb = document.getElementById("pipeline-table-body");
      if (!tb) return;
      const issues: Record<string, boolean> = {};
      (tb.querySelectorAll(".pipeline-checkbox") as NodeListOf<HTMLInputElement>).forEach((cb) => {
        cb.checked = selectAll.checked;
        if (selectAll.checked) issues[cb.getAttribute("data-issue") || ""] = true;
      });
      store.set("selectedIssues", selectAll.checked ? issues : {});
      updateBulkToolbar();
    });
  }
  tbody.querySelectorAll(".pipeline-row").forEach((tr) => {
    tr.addEventListener("click", () => {
      const issue = tr.getAttribute("data-issue");
      if (!issue) return;
      if (store.get("selectedPipelineIssue") === toIssue(issue)) closePipelineDetail();
      else fetchPipelineDetail(toIssue(issue));
    });
  });
}

function renderPipelinesTab(data: FleetState): void {
  const tbody = document.getElementById("pipeline-table-body");
  if (!tbody) return;
  const filter = store.get("pipelineFilter");
  const selected = store.get("selectedPipelineIssue");
  const checked = store.get("selectedIssues");
  const rows = collectPipelineRows(data);
  const filtered = filter !== "all" ? rows.filter((r) => r.status === filter) : rows;
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state"><p>No pipelines match filter</p></td></tr>';
    return;
  }
  tbody.innerHTML = filtered
    .map(
      (r) =>
        `<tr class="pipeline-row${selected === r.issue ? " row-selected" : ""}" data-issue="${escapeHtml(String(r.issue))}">` +
        `<td class="col-checkbox"><input type="checkbox" class="pipeline-checkbox" data-issue="${escapeHtml(String(r.issue))}"${checked[r.issue] ? " checked" : ""}></td>` +
        `<td class="col-issue">${escapeHtml(issueLabel(r.issue))}</td><td class="col-title">${escapeHtml(r.title)}</td>` +
        `<td><span class="status-badge ${r.status}">${r.status.toUpperCase()}</span></td>` +
        `<td class="col-stage">${escapeHtml(r.stage)}</td><td class="col-duration">${formatDuration(r.elapsed_s)}</td>` +
        `<td class="col-branch">${escapeHtml(r.branch)}</td></tr>`,
    )
    .join("");
  wirePipelineTableHandlers(tbody);
}

export function fetchPipelineDetail(issue: IssueRef): void {
  store.set("selectedPipelineIssue", issue);
  document.querySelectorAll("#pipeline-table-body .pipeline-row").forEach((tr) => {
    tr.classList.toggle("row-selected", tr.getAttribute("data-issue") === String(issue));
  });
  const panel = document.getElementById("pipeline-detail-panel");
  const title = document.getElementById("detail-panel-title");
  const body = document.getElementById("detail-panel-body");
  if (title) title.textContent = `Pipeline ${issueLabel(issue)}`;
  if (body) body.innerHTML = '<div class="empty-state"><p>Loading...</p></div>';
  if (panel) panel.classList.add("open");
  api
    .fetchPipelineDetail(issue)
    .then((detail) => { localPipelineDetail = detail; store.set("pipelineDetail", detail); renderPipelineDetail(detail); })
    .catch((err) => { if (body) body.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`; });
}

function renderStageTimelineHtml(detail: PipelineDetail): string {
  const history = detail.stageHistory || [];
  if (!history.length) return "";
  const items = history
    .map(
      (sh) =>
        `<div class="stage-timeline-item"><div class="stage-timeline-dot ${sh.stage === detail.stage ? "active" : "done"}"></div>` +
        `<span class="stage-timeline-name">${escapeHtml(sh.stage)}</span><span class="stage-timeline-duration">${formatDuration(sh.duration_s)}</span></div>`,
    )
    .join("");
  return `<div class="stage-timeline">${items}</div>`;
}

function renderPipelineDetail(detail: PipelineDetail): void {
  const body = document.getElementById("detail-panel-body");
  if (!body) return;
  const issue = detail.issue || store.get("selectedPipelineIssue");
  const svg = renderPipelineSVG({
    stagesDone: detail.stageHistory?.map((h) => h.stage) || [],
    stage: detail.stage, status: "", issue: detail.issue, title: detail.title,
    elapsed_s: detail.elapsed_s, iteration: 0, maxIterations: 0,
  });
  const meta =
    '<div class="detail-meta-row">' +
    (detail.branch ? `<div class="detail-meta-item">Branch: <span>${escapeHtml(detail.branch)}</span></div>` : "") +
    (detail.elapsed_s != null ? `<div class="detail-meta-item">Elapsed: <span>${formatDuration(detail.elapsed_s)}</span></div>` : "") +
    (detail.prLink ? `<div class="detail-meta-item">PR: <a href="${escapeHtml(detail.prLink)}" target="_blank">${escapeHtml(detail.prLink)}</a></div>` : "") +
    "</div>";
  body.innerHTML =
    `<div id="github-status-${issue}" class="github-status-banner"></div>` +
    `<div class="pipeline-svg-wrap">${svg}</div>` +
    renderStageTimelineHtml(detail) +
    meta +
    `<div class="quality-gate-panel" id="quality-gate-${issue}" style="display:none"></div>` +
    `<div class="approval-gate-banner" id="approval-gate-${issue}" style="display:none"></div>` +
    (issue ? renderArtifactViewer(issue, detail) : "");
  if (!issue) return;
  renderGitHubStatus(issue);
  setupArtifactTabs(issue, () => localPipelineDetail);
  checkApprovalGate(issue);
  loadQualityGates(issue);
}

function closePipelineDetail(): void {
  store.set("selectedPipelineIssue", null);
  store.set("pipelineDetail", null);
  localPipelineDetail = null;
  document.getElementById("pipeline-detail-panel")?.classList.remove("open");
  document.querySelectorAll("#pipeline-table-body .pipeline-row").forEach((tr) => { tr.classList.remove("row-selected"); });
}

export const pipelinesView: View = {
  init() { setupPipelineFilters(); },
  render(data: FleetState) { renderPipelinesTab(data); },
  destroy() {},
};
