// Team tab - connected developers grid + team activity

import * as api from "../core/api";
import { escapeHtml, issueLabel, timeAgo } from "../core/helpers";
import { store } from "../core/state";
import { icon } from "../design/icons";
import type { FleetState, TeamActivityEvent, TeamData, TeamDeveloper, View } from "../types/api";

let teamRefreshTimer: ReturnType<typeof setInterval> | null = null;

function fetchTeamData(): void {
  api.fetchTeam().then((data) => { store.set("teamCache", data); renderTeamGrid(data); renderTeamStats(data); }).catch(() => {});
  api.fetchTeamActivity().then((events) => { store.set("teamActivityCache", events); renderTeamActivity(events); }).catch(() => {});
}

function renderTeamStats(data: TeamData): void {
  const set = (id: string, n: number) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
  set("team-stat-online", data.total_online || 0);
  set("team-stat-pipelines", data.total_active_pipelines || 0);
  set("team-stat-queued", data.total_queued || 0);
}

function renderDeveloperCard(dev: TeamDeveloper): string {
  const presence = dev._presence || "offline";
  const initials = (dev.developer_id || "?").substring(0, 2).toUpperCase();
  const pipelines = (dev.active_jobs || [])
    .map(
      (job) =>
        `<div class="team-card-pipeline-item"><span class="team-card-pipeline-issue">${escapeHtml(issueLabel(job.issue))}</span>` +
        `<span class="team-card-pipeline-stage">${escapeHtml(job.stage || "\u2014")}</span></div>`,
    )
    .join("");
  return (
    `<div class="team-card"><div class="team-card-header">` +
    `<div class="team-card-avatar">${escapeHtml(initials)}</div>` +
    `<div class="team-card-info"><div class="team-card-name">${escapeHtml(dev.developer_id)}</div>` +
    `<div class="team-card-machine">${escapeHtml(dev.machine_name)}</div></div>` +
    `<div class="presence-dot ${presence}" title="${presence}"></div></div>` +
    `<div class="team-card-body">` +
    `<div class="team-card-row"><span class="team-card-row-label">Daemon</span><span class="team-card-row-value">${dev.daemon_running ? "\u25cf Running" : "\u25cb Stopped"}</span></div>` +
    `<div class="team-card-row"><span class="team-card-row-label">Active</span><span class="team-card-row-value">${(dev.active_jobs || []).length} pipelines</span></div>` +
    `<div class="team-card-row"><span class="team-card-row-label">Queued</span><span class="team-card-row-value">${(dev.queued || []).length} issues</span></div>` +
    (pipelines ? `<div class="team-card-pipelines">${pipelines}</div>` : "") +
    "</div></div>"
  );
}

function renderTeamGrid(data: TeamData): void {
  const grid = document.getElementById("team-grid");
  if (!grid) return;
  const devs = data.developers || [];
  grid.innerHTML = devs.length
    ? devs.map(renderDeveloperCard).join("")
    : `<div class="empty-state">${icon("users-round", 32)}<p>No developers connected. Run <code>shipwright connect start</code> to join.</p></div>`;
}

function renderTeamActivity(events: TeamActivityEvent[]): void {
  const container = document.getElementById("team-activity");
  if (!container) return;
  const items = Array.isArray(events) ? events : [];
  if (!items.length) { container.innerHTML = '<div class="empty-state">No team activity yet.</div>'; return; }
  container.innerHTML = items
    .slice(0, 50)
    .map((evt) => {
      const isCI = evt.from_developer === "github-actions";
      return (
        `<div class="team-activity-item"><span class="source-badge ${isCI ? "ci" : "local"}">${escapeHtml(isCI ? "CI" : evt.from_developer || "local")}</span>` +
        `<div class="team-activity-content"><div class="team-activity-text">${formatTeamEvent(evt)}</div>` +
        `<div class="team-activity-time">${evt.ts ? timeAgo(new Date(evt.ts)) : ""}</div></div></div>`
      );
    })
    .join("");
}

function formatTeamEvent(evt: TeamActivityEvent): string {
  const type = String(evt.type || "");
  const issue = evt.issue ? ` ${escapeHtml(issueLabel(evt.issue))}` : "";
  if (type.includes("pipeline.started")) return `Pipeline started${issue}`;
  if (type.includes("pipeline.completed") || type.includes("pipeline_completed")) {
    return `Pipeline ${evt.result === "success" ? "\u2713" : "\u2717"}${issue}`;
  }
  if (type.includes("stage.")) return `Stage ${escapeHtml(evt.stage || type.split(".").pop() || "")}${issue}`;
  if (type.includes("daemon.")) return escapeHtml(type.replace("daemon.", "Daemon: "));
  if (type.includes("ci.")) return escapeHtml(type.replace("ci.", "CI: ")) + issue;
  return escapeHtml(type) + issue;
}

function wireCopyBtn(id: string, val: string): void {
  const el = document.getElementById(id);
  el?.addEventListener("click", () => {
    void navigator.clipboard.writeText(val).then(() => {
      el.textContent = "Copied!";
      setTimeout(() => { el.textContent = "Copy"; }, 2000);
    });
  });
}

function renderInviteResult(data: { command: string; token: string; expires_hours?: number }): void {
  const result = document.getElementById("team-invite-result");
  if (!result) return;
  result.style.display = "";
  const hrs = data.expires_hours ?? 72;
  result.innerHTML =
    `<div class="invite-link-box"><span class="invite-label">Join command:</span>` +
    `<code class="invite-url" id="invite-url">${escapeHtml(data.command)}</code>` +
    `<button class="btn-sm" id="copy-invite">Copy</button></div>` +
    `<div class="invite-link-box"><span class="invite-label">Invite token (shown once, expires in ${hrs}h):</span>` +
    `<code class="invite-url" id="invite-token">${escapeHtml(data.token)}</code>` +
    `<button class="btn-sm" id="copy-invite-token">Copy</button></div>`;
  wireCopyBtn("copy-invite", data.command);
  wireCopyBtn("copy-invite-token", data.token);
}

function setupInviteButton(): void {
  const btn = document.getElementById("btn-create-invite");
  if (!btn || btn.dataset.wired) return;
  btn.dataset.wired = "1";
  btn.addEventListener("click", () => {
    (btn as HTMLButtonElement).disabled = true;
    btn.textContent = "Creating...";
    api
      .createTeamInvite({ expires_hours: 72 })
      .then((data) => renderInviteResult(data as { command: string; token: string; expires_hours?: number }))
      .catch(() => {
        const result = document.getElementById("team-invite-result");
        if (result) {
          result.style.display = "";
          result.innerHTML = '<div class="invite-error">Failed to create invite. Check server logs.</div>';
        }
      })
      .finally(() => { (btn as HTMLButtonElement).disabled = false; btn.textContent = "Create Invite Link"; });
  });
}

function loadIntegrationsStatus(): void {
  const container = document.getElementById("integrations-status");
  if (!container) return;
  api
    .fetchLinearStatus()
    .then((data) => {
      const connected = Boolean(data.connected || data.configured);
      const ghOk = data.github_connected !== false;
      container.innerHTML =
        `<div class="integrations-grid">` +
        `<div class="integration-card ${connected ? "integration-active" : "integration-inactive"}">` +
        `<div class="integration-name">${icon("git-branch", 18)} Linear</div>` +
        `<div class="integration-status">${connected ? "Connected" : "Not configured"}</div>` +
        (data.workspace ? `<div class="integration-detail">Workspace: ${escapeHtml(String(data.workspace))}</div>` : "") +
        (data.team_id ? `<div class="integration-detail">Team: ${escapeHtml(String(data.team_id))}</div>` : "") +
        `</div><div class="integration-card ${ghOk ? "integration-active" : "integration-inactive"}">` +
        `<div class="integration-name">${icon("git-branch", 18)} GitHub</div>` +
        `<div class="integration-status">${ghOk ? "Connected" : "Not configured"}</div></div></div>`;
    })
    .catch(() => { container.innerHTML = '<div class="empty-state"><p>Could not load status</p></div>'; });
}

function setupAdminDebug(): void {
  const output = document.getElementById("admin-debug-output");
  if (!output || output.dataset.wired) return;
  output.dataset.wired = "1";
  const bind = (id: string, fn: () => Promise<unknown>) => {
    document.getElementById(id)?.addEventListener("click", () => {
      output.innerHTML = '<div class="empty-state"><p>Loading...</p></div>';
      fn()
        .then((d) => { output.innerHTML = `<pre class="admin-debug-pre">${escapeHtml(JSON.stringify(d, null, 2))}</pre>`; })
        .catch((e) => { output.innerHTML = `<div class="empty-state"><p>Error: ${escapeHtml(String(e))}</p></div>`; });
    });
  };
  bind("btn-db-health", () => api.fetchDbHealth());
  bind("btn-db-events", () => api.fetchDbEvents(0, 50));
  bind("btn-db-jobs", () => api.fetchDbJobs());
  bind("btn-db-heartbeats", () => api.fetchDbHeartbeats());
  bind("btn-db-costs", () => api.fetchDbCostsToday());
}

function handleClaimClick(resultEl: HTMLElement | null, issueInput: HTMLInputElement, machineInput: HTMLInputElement): void {
  const issue = parseInt(issueInput?.value || "0", 10);
  const machine = machineInput?.value.trim();
  if (!issue || !machine) {
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--rose)">Issue # and machine name required</span>';
    return;
  }
  api
    .claimIssue(issue, machine)
    .then((data) => {
      if (!resultEl) return;
      resultEl.innerHTML = data.approved
        ? `<span style="color:var(--green)">Claimed #${issue} for ${escapeHtml(machine)}</span>`
        : `<span style="color:var(--amber)">Already claimed by ${escapeHtml(data.claimed_by || "unknown")}</span>`;
    })
    .catch((e) => { if (resultEl) resultEl.innerHTML = `<span style="color:var(--rose)">Error: ${escapeHtml(String(e))}</span>`; });
}

function handleReleaseClick(resultEl: HTMLElement | null, issueInput: HTMLInputElement, machineInput: HTMLInputElement): void {
  const issue = parseInt(issueInput?.value || "0", 10);
  const machine = machineInput?.value.trim();
  if (!issue) {
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--rose)">Issue # required</span>';
    return;
  }
  api
    .releaseIssue(issue, machine || undefined)
    .then(() => { if (resultEl) resultEl.innerHTML = `<span style="color:var(--green)">Released claim on #${issue}</span>`; })
    .catch((e) => { if (resultEl) resultEl.innerHTML = `<span style="color:var(--rose)">Error: ${escapeHtml(String(e))}</span>`; });
}

function setupClaimPanel(): void {
  const claimBtn = document.getElementById("btn-claim");
  if (!claimBtn || claimBtn.dataset.wired) return;
  claimBtn.dataset.wired = "1";
  const resultEl = document.getElementById("claim-result");
  const issueInput = document.getElementById("claim-issue") as HTMLInputElement;
  const machineInput = document.getElementById("claim-machine") as HTMLInputElement;
  claimBtn.addEventListener("click", () => handleClaimClick(resultEl, issueInput, machineInput));
  document.getElementById("btn-release")?.addEventListener("click", () => handleReleaseClick(resultEl, issueInput, machineInput));
}

export const teamView: View = {
  init() {
    fetchTeamData();
    setupInviteButton();
    loadIntegrationsStatus();
    setupAdminDebug();
    setupClaimPanel();
    if (teamRefreshTimer) clearInterval(teamRefreshTimer);
    teamRefreshTimer = setInterval(fetchTeamData, 10000);
  },
  render(data: FleetState) {
    const team = data.team ?? store.get("teamCache");
    if (team) { renderTeamGrid(team); renderTeamStats(team); }
  },
  destroy() {
    if (teamRefreshTimer) { clearInterval(teamRefreshTimer); teamRefreshTimer = null; }
  },
};
