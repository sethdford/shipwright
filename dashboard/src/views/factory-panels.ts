// 2026 Industry Metrics (DX Core 4 / Factory Economics), Cryptographic Proof Receipt,
// Circuit-Breaker Pill, and Safety Audit Log panel renderers.

import { GLYPHS, setPill } from "../components/ui/pill";
import * as api from "../core/api";
import { escapeHtml, formatTime, issueLabel } from "../core/helpers";
import type {
  BreakerSnapshot,
  FactoryEconomics,
  ProofReceipt,
  UsageLimitSnapshot,
} from "../types/api";

/** Updates the global header breaker pill from real server circuit-breaker state. */
export function updateBreakerPill(b?: BreakerSnapshot): void {
  const pill = document.getElementById("breaker-pill");
  if (!pill || !b) return;
  const labels: Record<BreakerSnapshot["state"], [Parameters<typeof setPill>[1], string, string]> = {
    closed: ["ok", GLYPHS.ok, "Breaker: closed"],
    paused: ["warn", GLYPHS.half, "Breaker: paused"],
    half_open: ["warn", GLYPHS.warn, "Breaker: half-open"],
    open: ["danger", GLYPHS.fail, "Breaker: open"],
  };
  const [tone, glyph, label] = labels[b.state] ?? ["neutral", GLYPHS.unknown, "Breaker: unknown"];
  setPill(pill, tone, glyph, label);
  pill.title = b.reason
    ? b.reason
    : `${b.failures}/${b.window} recent runs failed`;
}

/** "Usage limit: paused until … (n/max)" with the snippet as its title; null when not held. */
export function describeUsageLimit(u?: UsageLimitSnapshot): { label: string; title: string } | null {
  if (!u || u.state === "running") return null;
  const count = `${u.hit_count}/${u.max_resumes ?? "?"}`;
  const label =
    u.state === "paused_usage_limit"
      ? `Usage limit: paused until ${u.resume_at ? new Date(u.resume_at).toLocaleString() : "fallback"} (${count})`
      : `Usage limit: stopped (${count}) — shipwright resume`;
  return { label, title: u.snippet ?? "" };
}

/** Syncs the Triage daemon status pill and pause button from live FleetState. */
export function syncDaemonBadgeFromFleet(data: {
  daemon?: { running?: boolean; paused?: boolean };
  breaker?: BreakerSnapshot;
  usageLimit?: UsageLimitSnapshot;
}): void {
  const badge = document.getElementById("daemon-status-badge");
  if (!badge) return;
  const paused = Boolean(data.daemon?.paused || data.breaker?.paused);
  const running = Boolean(data.daemon?.running);
  const limit = describeUsageLimit(data.usageLimit);
  badge.dataset.state = data.usageLimit && limit ? data.usageLimit.state : paused ? "paused" : running ? "running" : "stopped";
  badge.title = limit?.title ?? "";
  if (limit) {
    const stopped = data.usageLimit?.state === "stopped_usage_limit";
    setPill(badge, stopped ? "danger" : "warn", stopped ? GLYPHS.fail : GLYPHS.half, limit.label);
  } else if (paused) setPill(badge, "warn", GLYPHS.half, "Intake paused");
  else if (running) setPill(badge, "ok", GLYPHS.ok, "Daemon running");
  else setPill(badge, "neutral", GLYPHS.unknown, "Daemon stopped");
  const pauseBtn = document.getElementById("daemon-btn-pause");
  if (pauseBtn) pauseBtn.textContent = paused ? "Resume intake" : "Pause intake";
}

function econCard(label: string, value: string, sub: string, tone: string): string {
  return (
    `<div class="econ-card" data-tone="${tone}">` +
    `<span class="econ-label">${escapeHtml(label)}</span>` +
    `<span class="econ-value">${escapeHtml(value)}</span>` +
    `<span class="econ-sub">${escapeHtml(sub)}</span></div>`
  );
}

/** A rate that nothing was measured for is a dash, not a bad or perfect score. */
function rateCard(label: string, pct: number | null, sub: string, toneOf: (pct: number) => string): string {
  return pct === null
    ? econCard(label, "\u2014", "no run has ended yet", "neutral")
    : econCard(label, `${pct.toFixed(1)}%`, sub, toneOf(pct));
}

/** Renders DX Core 4 + Uber Factory Economics strip (Cost/PR, First-Pass Yield, Rework, Autonomy). */
export function renderFactoryEconomics(econ: FactoryEconomics | undefined, container: HTMLElement | null): void {
  if (!container) return;
  if (!econ) { container.innerHTML = ""; return; }
  const c1 = econCard(
    "Cost / Shipped PR",
    econ.shipped_prs > 0 ? `$${econ.cost_per_pr.toFixed(2)}` : "\u2014",
    `${econ.shipped_prs} shipped \u00b7 $${econ.total_cost_usd.toFixed(2)} total`,
    econ.cost_per_pr > 25 ? "warn" : "ok",
  );
  const c2 = rateCard("First-Pass Yield", econ.first_pass_yield_pct, "merged without self-heal rework", (pct) =>
    pct >= 80 ? "ok" : pct >= 60 ? "warn" : "danger");
  const rework = `${econ.rework_runs} rework runs \u00b7 ${econ.dora_rework_grade}`;
  const c3 = rateCard("Rework Rate (DORA 5)", econ.rework_rate_pct, rework, (pct) =>
    pct <= 15 ? "ok" : pct <= 30 ? "warn" : "danger");
  const c4 = rateCard("Autonomy Rate", econ.autonomy_rate_pct, "completed without human override", (pct) =>
    pct >= 85 ? "ok" : "warn");
  let gridSlot = container.querySelector<HTMLElement>("[data-econ-grid]");
  if (!gridSlot) {
    gridSlot = document.createElement("div");
    gridSlot.setAttribute("data-econ-grid", "1");
    gridSlot.className = "econ-grid";
    container.prepend(gridSlot);
  }
  gridSlot.innerHTML = `${c1}${c2}${c3}${c4}`;
  renderModelRoiPanel(container);
}

function checkRow(label: string, ok: boolean | undefined): string {
  const cls = ok === true ? "gate-pass" : ok === false ? "gate-fail" : "gate-na";
  const sym = ok === true ? "\u2713" : ok === false ? "\u2717" : "\u2014";
  return `<span class="proof-check ${cls}">${sym} ${escapeHtml(label)}</span>`;
}

/** Renders the SHA-256 cryptographic ProofReceipt in Run Detail. */
export function renderProofReceipt(
  receipt: ProofReceipt | undefined,
  mergeRisk?: Record<string, unknown>,
): string {
  if (!receipt && !mergeRisk) {
    return '<div class="empty-state"><p>No cryptographic proof receipt recorded yet for this run.</p></div>';
  }
  const v = receipt?.verification || {};
  const d = receipt?.digests || {};
  const s = receipt?.sizing || {};
  const risk = receipt?.mergeRisk || (mergeRisk as ProofReceipt["mergeRisk"]);
  const shortSha = (h?: string) => (h ? `${h.slice(0, 12)}\u2026` : "\u2014");
  const roles = s.roles?.length ? s.roles.join(", ") : "\u2014";
  const riskPct = risk?.probability != null ? `${(risk.probability * 100).toFixed(0)}%` : "\u2014";

  return (
    `<div class="proof-card">` +
    `<div class="proof-header">` +
    `<span class="proof-title">SHA-256 Proof Receipt</span>` +
    `<code class="proof-sha" title="${escapeHtml(d.receiptSha256 || "")}">${escapeHtml(shortSha(d.receiptSha256))}</code>` +
    `</div>` +
    `<div class="proof-checks">` +
    checkRow("Tests", v.testsPassed) +
    checkRow("Diff audit", v.diffAuditPassed) +
    checkRow("Review", v.reviewApproved) +
    `<span class="proof-check">App proof: ${escapeHtml(v.appProofStatus || "n/a")}</span>` +
    `</div>` +
    `<dl class="proof-meta">` +
    `<dt>Team topology</dt><dd>${escapeHtml(s.tier || "\u2014")} / ${escapeHtml(s.topology || "\u2014")} (${escapeHtml(roles)})</dd>` +
    `<dt>Patch digest</dt><dd><code>${escapeHtml(shortSha(d.patchSha256))}</code></dd>` +
    `<dt>Test output</dt><dd><code>${escapeHtml(shortSha(d.testOutputSha256))}</code></dd>` +
    `<dt>Merge risk</dt><dd>${escapeHtml(risk?.verdict || "\u2014")} (${riskPct})</dd>` +
    `<dt>Self-heal / Cost</dt><dd>${receipt?.dora?.selfHealCycles ?? 0} cycles \u00b7 $${(receipt?.dora?.costUsd ?? 0).toFixed(2)}</dd>` +
    `</dl></div>`
  );
}

/** Loads the human intervention audit log into the target element (used in Safety). */
export function loadAuditLogInto(containerId: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  api
    .fetchAuditLog()
    .then((data) => {
      const entries = data.entries || [];
      if (entries.length === 0) {
        el.innerHTML =
          '<div class="empty-state"><p>No audit entries yet. Daemon controls, approvals, and brake actions appear here.</p></div>';
        return;
      }
      el.innerHTML =
        `<div class="audit-list">` +
        entries
          .slice(0, 50)
          .map((e) => {
            const ts = e.ts ? formatTime(String(e.ts)) : "";
            const action = String(e.action || "unknown");
            const issue = e.issue ? ` ${escapeHtml(issueLabel(e.issue))}` : "";
            const details = Object.entries(e)
              .filter(([k]) => !["ts", "ts_epoch", "action", "issue"].includes(k))
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(", ");
            return (
              `<div class="audit-entry"><span class="audit-ts">${ts}</span>` +
              `<span class="audit-action">${escapeHtml(action)}${issue}</span>` +
              (details ? `<span class="audit-details">${escapeHtml(details)}</span>` : "") +
              `</div>`
            );
          })
          .join("") +
        `</div>`;
    })
    .catch(() => {
      el.innerHTML = '<div class="empty-state"><p>Could not load audit log</p></div>';
    });
}

interface RoiRow {
  model: string;
  runs: number;
  firstPassMergeRatePct: number;
  costPerMergedPrUsd: number | null;
  avgMutationKillPct: number | null;
  riskGrade: string | null;
}

let lastRoiFetchAt = 0;
let cachedRoiHtml: string | null = null;

function buildRoiPanelHtml(data: { models?: RoiRow[]; recommendations?: string[] }): string {
  const rows = (data.models ?? [])
    .slice(0, 6)
    .map(
      (m) =>
        `<tr><td>${escapeHtml(m.model)}</td><td>${m.runs}</td><td>${m.firstPassMergeRatePct}%</td>` +
        `<td>${m.costPerMergedPrUsd !== null ? `$${m.costPerMergedPrUsd.toFixed(2)}` : "n/a"}</td>` +
        `<td>${m.avgMutationKillPct !== null ? `${m.avgMutationKillPct}%` : "—"}</td>` +
        `<td><span class="grade-badge">${escapeHtml(m.riskGrade ?? "not graded")}</span></td></tr>`,
    )
    .join("");
  const recs = (data.recommendations ?? [])
    .map((rec) => `<li class="roi-rec">${escapeHtml(rec)}</li>`)
    .join("");
  return (
    `<div class="frontier-roi-head"><strong>Model ROI &amp; Risk Attribution</strong>` +
    `<span class="dim">A2A v1.0 · /a2a · /.well-known/agent-card.json</span></div>` +
    (rows
      ? `<table class="roi-table"><thead><tr><th>Model</th><th>Runs</th><th>Merge%</th><th>$/PR</th><th>Mut%</th><th>Grade</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="dim">No model-attributed runs yet — run <code>shipwright roi</code>.</div>`) +
    (recs ? `<ul class="roi-recs">${recs}</ul>` : "")
  );
}

/** Renders the Per-Model ROI & A2A v1.0 Readiness panel inside Triage Overview (30s TTL). */
export function renderModelRoiPanel(hostEl: HTMLElement | null): void {
  if (!hostEl || typeof fetch !== "function") return;
  let slot = hostEl.querySelector<HTMLElement>("[data-frontier-roi]");
  if (!slot) {
    slot = document.createElement("div");
    slot.setAttribute("data-frontier-roi", "1");
    slot.className = "frontier-roi-panel";
    slot.hidden = !cachedRoiHtml;
    if (cachedRoiHtml) slot.innerHTML = cachedRoiHtml;
    hostEl.appendChild(slot);
  }
  const now = Date.now();
  if (cachedRoiHtml && now - lastRoiFetchAt < 30_000) return;
  lastRoiFetchAt = now;
  const target = slot;
  fetch("/api/roi?days=30")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { models?: RoiRow[]; recommendations?: string[] } | null) => {
      if (!data) return;
      cachedRoiHtml = buildRoiPanelHtml(data);
      target.innerHTML = cachedRoiHtml;
      target.hidden = false;
    })
    .catch(() => {
      /* keep hidden or cached HTML if fetch fails */
    });
}
