// Pipeline detail artifacts, GitHub status, quality gates, and approval gates (extracted from views/pipelines.ts)
import { renderLogViewer } from "../components/terminal";
import { confirmDialog } from "../components/ui/dialog";
import { toast } from "../components/ui/toast";
import * as api from "../core/api";
import { escapeHtml, formatMarkdown } from "../core/helpers";
import type { PipelineDetail } from "../types/api";
import { renderProofReceipt } from "./factory-panels";

export function renderArtifactViewer(issue: number, detail: PipelineDetail): string {
  const tabs = [
    ["proof", "Proof"], ["team-plan", "Team Plan"], ["plan", "Plan"], ["design", "Design"],
    ["dod", "DoD"], ["reasoning", "Reasoning"], ["failures", "Failures"], ["tests", "Tests"],
    ["review", "Review"], ["logs", "Logs"],
  ];
  const btns = tabs
    .map(([k, l], i) => `<button class="artifact-tab-btn${i === 0 ? " active" : ""}" data-artifact="${k}" data-issue="${issue}">${escapeHtml(l)}</button>`)
    .join("");
  const initial =
    detail.proofReceipt || detail.mergeRisk
      ? renderProofReceipt(detail.proofReceipt, detail.mergeRisk)
      : detail.plan
        ? `<div class="detail-plan-content">${formatMarkdown(detail.plan)}</div>`
        : renderProofReceipt(undefined, undefined);
  return `<div class="artifact-viewer"><div class="artifact-tabs">${btns}</div><div class="artifact-content" id="artifact-content-${issue}">${initial}</div></div>`;
}

export function setupArtifactTabs(issue: number, getDetail: () => PipelineDetail | null): void {
  document.querySelectorAll(`.artifact-tab-btn[data-issue="${issue}"]`).forEach((btn) => {
    btn.addEventListener("click", () => {
      const artifact = btn.getAttribute("data-artifact");
      const iss = btn.getAttribute("data-issue");
      document.querySelectorAll(`.artifact-tab-btn[data-issue="${iss}"]`).forEach((s) => { s.classList.remove("active"); });
      btn.classList.add("active");
      if (iss && artifact) fetchArtifact(Number(iss), artifact, getDetail());
    });
  });
}

function renderInlineArtifact(detail: PipelineDetail | null, type: string): string | null {
  if (!detail) return null;
  if (type === "proof") return renderProofReceipt(detail.proofReceipt, detail.mergeRisk);
  const map: Record<string, string | undefined> = { "team-plan": detail.teamPlan, plan: detail.plan, design: detail.design, dod: detail.dod };
  const md = map[type];
  return md ? `<div class="detail-plan-content">${formatMarkdown(md)}</div>` : null;
}

function loadReasoningArtifact(issue: number, container: HTMLElement): void {
  api
    .fetchPipelineReasoning(issue)
    .then((data) => {
      const list = data.reasoning || [];
      if (!list.length) {
        container.innerHTML = '<div class="empty-state"><p>No reasoning data available. Agent reasoning will appear here as stages complete.</p></div>';
        return;
      }
      const rows = list
        .map((r) => {
          const content = String(r.content || r.summary || r.description || "");
          const body = r.type === "markdown" ? formatMarkdown(content) : escapeHtml(content);
          return `<div class="reasoning-entry"><div class="reasoning-stage">${escapeHtml(String(r.stage || "general"))}</div><div class="reasoning-content">${body}</div></div>`;
        })
        .join("");
      container.innerHTML = `<div class="reasoning-list">${rows}</div>`;
    })
    .catch(() => { container.innerHTML = '<div class="empty-state"><p>Could not load reasoning data</p></div>'; });
}

function loadFailuresArtifact(issue: number, container: HTMLElement): void {
  api
    .fetchPipelineFailures(issue)
    .then((data) => {
      const list = data.failures || [];
      if (!list.length) {
        container.innerHTML = '<div class="empty-state"><p>No failures recorded for this pipeline.</p></div>';
        return;
      }
      const rows = list
        .map((f) => {
          const rc = f.root_cause ? `<div class="failure-root-cause"><strong>Root cause:</strong> ${escapeHtml(String(f.root_cause))}</div>` : "";
          const fix = f.fix || f.suggested_fix;
          const fixHtml = fix ? `<div class="failure-fix"><strong>Fix:</strong> ${escapeHtml(String(fix))}</div>` : "";
          return `<div class="failure-entry"><div class="failure-type">${escapeHtml(String(f.type || f.stage || "unknown"))}</div><div class="failure-desc">${escapeHtml(String(f.description || f.error || f.message || ""))}</div>${rc}${fixHtml}</div>`;
        })
        .join("");
      container.innerHTML = `<div class="failure-analysis-list">${rows}</div>`;
    })
    .catch(() => { container.innerHTML = '<div class="empty-state"><p>Could not load failure data</p></div>'; });
}

function fetchArtifact(issue: number, type: string, detail: PipelineDetail | null): void {
  const container = document.getElementById(`artifact-content-${issue}`);
  if (!container) return;
  container.innerHTML = '<div class="empty-state"><p>Loading...</p></div>';
  const inline = renderInlineArtifact(detail, type);
  if (inline !== null) { container.innerHTML = inline; return; }
  if (type === "reasoning") { loadReasoningArtifact(issue, container); return; }
  if (type === "failures") { loadFailuresArtifact(issue, container); return; }
  api
    .fetchArtifact(issue, type)
    .then((data) => {
      if (type === "logs") container.innerHTML = renderLogViewer(data.content || "");
      else if (data.content) container.innerHTML = `<div class="detail-plan-content">${formatMarkdown(data.content)}</div>`;
      else container.innerHTML = `<div class="empty-state"><p>No ${escapeHtml(type)} artifact recorded yet.</p></div>`;
    })
    .catch((err) => { container.innerHTML = `<div class="empty-state"><p>Not available: ${escapeHtml(String(err))}</p></div>`; });
}

interface GitHubStatusCheck {
  name?: string;
  status?: string;
}

interface GitHubStatusResponse {
  configured?: boolean;
  issue_state?: string;
  pr_number?: number;
  pr_url?: string;
  checks?: GitHubStatusCheck[];
}

export function renderGitHubStatus(issue: number): void {
  const container = document.getElementById(`github-status-${issue}`);
  if (!container) return;
  api
    .fetchGitHubStatus(issue)
    .then((raw) => {
      const data = raw as GitHubStatusResponse;
      if (!data.configured) { container.innerHTML = ""; return; }
      let html = '<div class="github-banner">';
      if (data.issue_state) html += `<span class="github-badge ${escapeHtml(data.issue_state)}">${escapeHtml(data.issue_state)}</span>`;
      if (data.pr_number) html += `<a class="github-link" href="${escapeHtml(data.pr_url || "")}" target="_blank">PR #${data.pr_number}</a>`;
      if (data.checks?.length) {
        const checks = data.checks
          .map((c) => {
            const ci = c.status === "success" ? "\u2713" : c.status === "failure" ? "\u2717" : "\u25CF";
            const cls = c.status === "success" ? "github-badge success" : c.status === "failure" ? "github-badge failure" : "github-badge pending";
            return `<span class="${cls}" title="${escapeHtml(c.name || "")}">${ci}</span>`;
          })
          .join("");
        html += `<span class="github-checks">${checks}</span>`;
      }
      container.innerHTML = `${html}</div>`;
    })
    .catch(() => { container.innerHTML = ""; });
}

export function loadQualityGates(issue: number): void {
  const panel = document.getElementById(`quality-gate-${issue}`);
  if (!panel) return;
  api
    .fetchPipelineQuality(issue)
    .then((data) => {
      const results = data.results || [];
      if (!results.length) { panel.style.display = "none"; return; }
      panel.style.display = "";
      const allPassed = results.every((r) => r.passed);
      const rows = results
        .map((r) => {
          const valStr = r.value !== null && r.value !== undefined ? String(r.value) : "N/A";
          return `<div class="quality-gate-rule ${r.passed ? "gate-pass" : "gate-fail"}"><span class="gate-status">${r.passed ? "\u2713" : "\u2717"}</span><span class="gate-name">${escapeHtml(r.name.replace(/_/g, " "))}</span><span class="gate-threshold">${r.operator} ${r.threshold}</span><span class="gate-value">Current: ${escapeHtml(valStr)}</span></div>`;
        })
        .join("");
      panel.innerHTML = `<div class="quality-gate-header"><span class="quality-icon">${allPassed ? "\u2705" : "\u26A0\uFE0F"}</span><span class="quality-title">Quality Gates${allPassed ? " - All Passing" : ""}</span></div><div class="quality-gate-rules">${rows}</div>`;
    })
    .catch(() => { panel.style.display = "none"; });
}

function wireApprovalActions(banner: HTMLElement, issue: number, stage: string): void {
  document.getElementById(`approve-${issue}`)?.addEventListener("click", () => {
    api
      .approveGate(issue, stage)
      .then(() => {
        banner.innerHTML = '<div class="approval-approved">Approved. Agent will proceed.</div>';
        setTimeout(() => { banner.style.display = "none"; }, 3000);
      })
      .catch((e) => toast(`Approval failed: ${String(e)}`, "error"));
  });
  document.getElementById(`reject-${issue}`)?.addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: `Reject #${issue} (${stage})?`,
      body: "The run will stop at this gate and log the rejection to the audit trail.",
      confirmLabel: "Reject run",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return;
    api
      .rejectGate(issue, stage, "Rejected from dashboard")
      .then(() => {
        banner.innerHTML = '<div class="approval-rejected">Rejected. Agent will stop.</div>';
        setTimeout(() => { banner.style.display = "none"; }, 3000);
      })
      .catch((e) => toast(`Rejection failed: ${String(e)}`, "error"));
  });
}

export function checkApprovalGate(issue: number, currentStage: string): void {
  const banner = document.getElementById(`approval-gate-${issue}`);
  if (!banner) return;
  api
    .fetchApprovalGates()
    .then((config) => {
      if (!config.enabled) { banner.style.display = "none"; return; }
      const gatedStages = config.stages || [];
      const pending = (config.pending || []).find((p) => p.issue === issue);
      if (pending) {
        banner.style.display = "";
        banner.innerHTML =
          `<div class="approval-gate-waiting"><span class="approval-icon">\u{1F6D1}</span>` +
          `<span>Awaiting approval to proceed to <strong>${escapeHtml(pending.stage)}</strong></span>` +
          `<div class="approval-actions"><button class="btn-primary btn-sm" id="approve-${issue}">Approve</button>` +
          `<button class="btn-danger btn-sm" id="reject-${issue}">Reject</button></div></div>`;
        wireApprovalActions(banner, issue, pending.stage);
      } else if (gatedStages.includes(currentStage)) {
        banner.style.display = "";
        banner.innerHTML = `<div class="approval-gate-info"><span class="approval-icon">\u{1F512}</span><span>Approval gates are enabled for: ${gatedStages.map((s) => escapeHtml(s)).join(", ")}</span></div>`;
      } else {
        banner.style.display = "none";
      }
    })
    .catch(() => { banner.style.display = "none"; });
}
