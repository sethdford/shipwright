// Activity tab - filterable event feed with pagination

import * as api from "../core/api";
import { escapeHtml, formatDuration, formatTime, getBadgeClass, getTypeShort, issueLabel } from "../core/helpers";
import { store } from "../core/state";
import type { FleetState, View } from "../types/api";
import { loadAuditLogInto } from "./factory-panels";

function setupActivityFilters(): void {
  const bar = document.getElementById("activity-filters");
  if (bar && !bar.dataset.wired) {
    bar.dataset.wired = "1";
    bar.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        store.set("activityFilter", chip.getAttribute("data-filter") || "all");
        bar.querySelectorAll(".filter-chip").forEach((s) => { s.classList.remove("active"); });
        chip.classList.add("active");
        renderActivityTimeline();
      });
    });
  }

  const issueFilter = document.getElementById("activity-issue-filter") as HTMLInputElement | null;
  if (issueFilter && !issueFilter.dataset.wired) {
    issueFilter.dataset.wired = "1";
    issueFilter.addEventListener("input", () => {
      store.set("activityIssueFilter", issueFilter.value.replace(/[^0-9]/g, ""));
      renderActivityTimeline();
    });
  }

  const loadMoreBtn = document.getElementById("load-more-btn");
  if (loadMoreBtn && !loadMoreBtn.dataset.wired) {
    loadMoreBtn.dataset.wired = "1";
    loadMoreBtn.addEventListener("click", loadMoreActivity);
  }
}

function loadActivity(): void {
  store.update({ activityOffset: 0, activityEvents: [] });

  api
    .fetchActivity({ limit: 50, offset: 0 })
    .then((result) => {
      store.update({
        activityEvents: result.events || [],
        activityHasMore: result.hasMore || false,
        activityOffset: (result.events || []).length,
      });
      renderActivityTimeline();
    })
    .catch((err) => {
      const el = document.getElementById("activity-timeline");
      if (el)
        el.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`;
    });
}

function loadMoreActivity(): void {
  const btn = document.getElementById("load-more-btn") as HTMLButtonElement;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Loading...";
  }

  const offset = store.get("activityOffset");
  api
    .fetchActivity({ limit: 50, offset })
    .then((result) => {
      const existing = store.get("activityEvents");
      const newEvents = result.events || [];
      const merged = [...existing, ...newEvents];
      store.update({
        activityEvents: merged.length > 500 ? merged.slice(-500) : merged,
        activityHasMore: result.hasMore || false,
        activityOffset: existing.length + newEvents.length,
      });
      renderActivityTimeline();
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Load more";
      }
    })
    .catch(() => {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Load more";
      }
    });
}

/** A number alone finds that issue in every repository. */
const isIssue = (issue: unknown, wanted: string): boolean =>
  String(issue) === wanted || String(issue).endsWith(`#${wanted}`);

const SKIP_DETAIL_KEYS = new Set(["ts", "type", "timestamp", "issue", "stage", "duration_s", "issueTitle", "title"]);

function formatEventDetail(ev: Record<string, unknown>): string {
  const head = [ev.stage ? `stage=${ev.stage}` : "", ev.issueTitle || ev.title || ""].filter(Boolean).join(" ").trim();
  if (head) return head;
  return Object.entries(ev)
    .filter(([k]) => !SKIP_DETAIL_KEYS.has(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
}

function renderActivityRow(ev: Record<string, unknown>): string {
  const typeRaw = String(ev.type || "unknown");
  return (
    `<div class="timeline-row">` +
    `<span class="timeline-ts">${formatTime(String(ev.ts || ev.timestamp || ""))}</span>` +
    `<span class="activity-badge ${getBadgeClass(typeRaw)}">${escapeHtml(getTypeShort(typeRaw))}</span>` +
    (ev.issue ? `<span class="timeline-issue">${escapeHtml(issueLabel(ev.issue))}</span>` : "") +
    `<span class="timeline-detail">${escapeHtml(formatEventDetail(ev))}</span>` +
    (ev.duration_s != null ? `<span class="timeline-duration">${formatDuration(Number(ev.duration_s))}</span>` : "") +
    `</div>`
  );
}

function renderActivityTimeline(): void {
  const container = document.getElementById("activity-timeline");
  const loadMoreWrap = document.getElementById("activity-load-more");
  if (!container) return;
  const activityFilter = store.get("activityFilter");
  const activityIssueFilter = store.get("activityIssueFilter");
  const activityHasMore = store.get("activityHasMore");
  const filtered = store.get("activityEvents").filter((ev) => {
    const typeRaw = String(ev.type || "");
    if (activityFilter !== "all" && getBadgeClass(typeRaw) !== activityFilter && !typeRaw.includes(activityFilter)) return false;
    if (activityIssueFilter && !isIssue(ev.issue, activityIssueFilter)) return false;
    return true;
  });
  container.innerHTML = filtered.length
    ? filtered.map(renderActivityRow).join("")
    : '<div class="empty-state"><p>No matching events</p></div>';
  if (loadMoreWrap) loadMoreWrap.style.display = activityHasMore ? "" : "none";
}

export const activityView: View = {
  init() {
    setupActivityFilters();
    if (store.get("activityEvents").length === 0) loadActivity();
    loadAuditLogInto("safety-audit-log");
  },
  render(_data: FleetState) {
    renderActivityTimeline();
  },
  destroy() {},
};
