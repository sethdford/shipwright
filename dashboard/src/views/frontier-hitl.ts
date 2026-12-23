import { escapeHtml } from "../core/helpers";

function renderScorecardSection(
  attr: string,
  title: string,
  badgeId: string,
  badgeFallback: string,
  gridId: string,
  gridFallback: string,
  bar?: { id: string; fallback: string },
): string {
  const barHtml = bar
    ? `<div id="${bar.id}" class="frontier-meta" style="margin-top:6px;font-size:12px">${bar.fallback}</div>`
    : "";
  return (
    `<div class="frontier-card frontier-wide" ${attr}="1">` +
    `<div class="frontier-card-head"><h3>${title}</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="${badgeId}">${badgeFallback}</span></div>` +
    `${barHtml}` +
    `<div id="${gridId}" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">${gridFallback}</div></div>`
  );
}

export function renderHitlAndTraceCard(): string {
  return [
    renderScorecardSection("data-autonomy-v9", "v9.0 Post-Late-2026-Frontier Control Plane", "v9-verdict-badge", "v9.0 Loading…", "v9-engines-grid", "Loading v9.0 Post-Frontier engines…", {
      id: "v9-telemetry-bar",
      fallback: "Reading live ADR-0034 engines: SWE-Fuzz, HarnessTax, ExpGraph, Z3 Guards, Counterfactual Credit &amp; AlphaEvolve…",
    }),
    renderScorecardSection("data-autonomy-v8", "v8.0 Beyond-Late-2026-Frontier &amp; Hybrid Post-Quantum Control Plane", "v8-verdict-badge", "v8.0 Loading…", "v8-engines-grid", "Loading v8.0 Beyond-Frontier engines…", {
      id: "v8-telemetry-bar",
      fallback: "Reading live ADR-0033 engines, PASAC 5-layer BAS, SGVR clarity &amp; sealed receipts…",
    }),
    renderScorecardSection("data-autonomy-v7", "v7.0 Zero-Human-Review &amp; &lt;250-LOC PCC Kernel", "v7-verdict-badge", "v7.0 Loading…", "v7-pillars-grid", "Loading v7.0 Zero-Human-Review pillars…", {
      id: "v7-telemetry-bar",
      fallback: "Reading live PCC kernel verdicts, Shadow-Twin equivalence &amp; Progressive Canary telemetry…",
    }),
    renderScorecardSection("data-autonomy-v6", "v6.0 Beyond-the-Frontier Control Plane", "v6-tier-badge", "v6.0 Loading…", "v6-pillars-grid", "Loading v6.0 pillars…", {
      id: "v6-telemetry-bar",
      fallback: "Reading live MGM archive, RefineAct guard audit &amp; SAGE self-play telemetry…",
    }),
    renderScorecardSection("data-autonomy-v5", "v5.0 AI-Led Autonomy Command", "v5-maturity-badge", "Loading…", "v5-pillars-grid", "Loading v5 formal proofs, SRE triggers, spec-sync, immune &amp; merge-train…"),
    `<div class="frontier-card frontier-wide" data-hitl-panel="1">` +
      `<div class="frontier-card-head"><h3>Interactive HITL Governance &amp; Live Agent Trace</h3>` +
      `<span class="frontier-pill" data-tone="ok" id="hitl-stream-badge">SSE Live</span></div>` +
      `<div class="a2a-controls">` +
      `<input id="hitl-issue-input" type="number" min="1" placeholder="Issue #" aria-label="Issue number" style="width:92px" />` +
      `<input id="hitl-reason-input" type="text" placeholder="Operator reason (required)" aria-label="Operator reason" style="flex:1;min-width:160px" />` +
      `<button type="button" class="btn-primary" data-hitl-action="approve">Approve</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="request_changes">Request Changes</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="rollback_canary">Rollback Canary</button>` +
      `<button type="button" class="btn-danger" data-hitl-action="kill_switch">Kill Switch</button>` +
      `</div><pre id="hitl-trace-output" class="frontier-code">Connecting to /api/frontier/trace-stream…</pre></div>`,
  ].join("");
}

/** What a version's card can claim: how many commands it ships, and when one last left a record. */
export function engineBadge(data: Record<string, unknown>, fallbackVersion: string): string {
  const version = String(data.version ?? fallbackVersion);
  const count = `v${version} · ${String(data.totalEngines ?? 0)} commands`;
  if (typeof data.telemetry !== "object" || data.telemetry === null) return count;
  const at = (data.telemetry as Record<string, unknown>).lastUpdatedAt;
  return `${count} · ${typeof at === "string" ? `last used ${at.slice(0, 10)}` : "not used yet"}`;
}

function renderPillarTile(p: Record<string, unknown>): string {
  const label = escapeHtml(String(p.label ?? p.name ?? ""));
  const detail = escapeHtml(String(p.detail ?? ""));
  const status = String(p.status ?? "available");
  const isActive = status === "active";
  const color = isActive ? "var(--ok,#4ade80)" : "var(--text-muted,#94a3b8)";
  const icon = isActive ? "✓" : "○";
  return (
    `<div style="display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2,rgba(255,255,255,0.03))">` +
    `<span style="font-size:12px;font-weight:600;color:${color}">${icon} ${label}</span>` +
    `<span style="font-size:11px;color:var(--text-muted);line-height:1.35">${detail}</span>` +
    `</div>`
  );
}

/** A measured share, or the plain fact that there is none. */
const percent = (value: unknown): string => (typeof value === "number" ? `${value}%` : "no data");

function formatV7Telemetry(data: Record<string, unknown>): string {
  return [
    `Verdicts: ${String(data.recordedPccVerdicts ?? 0)}`,
    `Auto-merge: ${percent(data.autoMergeRatePct)}`,
    `SatisFix: ${percent(data.satisfixAvgCoveragePct)}`,
    `Shadow Eq: ${percent(data.shadowEquivalencePct)}`,
    `Canary: ${percent(data.canaryStagePct)}`,
  ].join(" · ");
}

function hydrateAutonomyV7(root: HTMLElement): void {
  const badge = root.querySelector<HTMLElement>("#v7-verdict-badge");
  const bar = root.querySelector<HTMLElement>("#v7-telemetry-bar");
  const grid = root.querySelector<HTMLElement>("#v7-pillars-grid");
  if (!grid || typeof fetch !== "function") return;
  fetch("/api/frontier/v7")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      if (badge) {
        badge.textContent = `v${String(data.version ?? "7.0.0")} · ${String(data.recordedPccVerdicts ?? 0)} verdict(s)`;
      }
      if (bar) bar.textContent = formatV7Telemetry(data);
      const pillars = Array.isArray(data.pillars) ? (data.pillars as Array<Record<string, unknown>>) : [];
      grid.innerHTML = pillars.map(renderPillarTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

function formatV6Telemetry(data: Record<string, unknown>): string {
  const t = (data.telemetry ?? {}) as Record<string, unknown>;
  const parts = [
    `Durability: ${escapeHtml(String(data.durabilityBackend ?? "sqlite"))}`,
    `MGM Gen: ${String(t.mgmGeneration ?? 0)}`,
    `PatchGuard CVEs: ${String(t.patchGuardCvesProved ?? 0)}/${String(t.patchGuardCvesChecked ?? 0)} proved`,
    `Guard Checks: ${String(t.guardChecksTotal ?? 0)} (${String(t.guardBlockedTotal ?? 0)} blocked · ${String(t.bftVetoesTotal ?? 0)} BFT veto)`,
    `SAGE Rounds: ${String(t.selfPlayRounds ?? 0)}`,
    `HITL: ${String(t.hitlActionsCount ?? 0)}`,
  ];
  return parts.join(" · ");
}

function hydrateAutonomyV6(root: HTMLElement): void {
  const badge = root.querySelector<HTMLElement>("#v6-tier-badge");
  const bar = root.querySelector<HTMLElement>("#v6-telemetry-bar");
  const grid = root.querySelector<HTMLElement>("#v6-pillars-grid");
  if (!grid || typeof fetch !== "function") return;
  fetch("/api/frontier/v6")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      const active = String(data.activePillars ?? 0);
      const total = String(data.installedPillars ?? 5);
      if (badge) badge.textContent = `v6.0 · ${active}/${total} Observed (${String(data.scorePct ?? 0)}%)`;
      if (bar) bar.textContent = formatV6Telemetry(data);
      const pillars = Array.isArray(data.pillars) ? (data.pillars as Array<Record<string, unknown>>) : [];
      grid.innerHTML = pillars.map(renderPillarTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

function hydrateAutonomyV5(root: HTMLElement): void {
  const badge = root.querySelector<HTMLElement>("#v5-maturity-badge");
  const grid = root.querySelector<HTMLElement>("#v5-pillars-grid");
  if (!grid || typeof fetch !== "function") return;
  fetch("/api/frontier/autonomy-v5")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      if (badge) badge.textContent = `${String(data.activePillars ?? 0)}/${String(data.installedPillars ?? 5)} Observed`;
      const pillars = Array.isArray(data.pillars) ? (data.pillars as Array<Record<string, unknown>>) : [];
      grid.innerHTML = pillars.map(renderPillarTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

function appendTraceLine(out: HTMLElement, line: string): void {
  const prev = out.textContent?.startsWith("Connecting") ? "" : `${out.textContent ?? ""}\n`;
  const lines = `${prev}${line}`.trim().split("\n").slice(-8);
  out.textContent = lines.join("\n");
}

function wireHitlButtons(root: HTMLElement, out: HTMLElement): void {
  const issueEl = root.querySelector<HTMLInputElement>("#hitl-issue-input");
  const reasonEl = root.querySelector<HTMLInputElement>("#hitl-reason-input");
  for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>("[data-hitl-action]"))) {
    btn.addEventListener("click", () => {
      const action = btn.getAttribute("data-hitl-action") || "approve";
      const reason = (reasonEl?.value || "").trim() || `Operator clicked ${action}`;
      const issue = issueEl?.value ? Number(issueEl.value) : undefined;
      fetch("/api/frontier/hitl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, issue, reason }),
      })
        .then((r) => r.json())
        .then((res: Record<string, unknown>) => {
          appendTraceLine(out, `[HITL] ${escapeHtml(String(res.action ?? action))} → ${String(res.status ?? res.error ?? "ok")}`);
        })
        .catch((err: unknown) => {
          appendTraceLine(out, `[HITL error] ${String(err)}`);
        });
    });
  }
}

function hydrateVersionEngines(
  root: HTMLElement,
  opts: {
    url: string;
    badgeId: string;
    barId: string;
    gridId: string;
    fallbackVer: string;
    formatBar: (data: Record<string, unknown>) => string;
  },
): void {
  const badge = root.querySelector<HTMLElement>(opts.badgeId);
  const bar = root.querySelector<HTMLElement>(opts.barId);
  const grid = root.querySelector<HTMLElement>(opts.gridId);
  if (!grid || typeof fetch !== "function") return;
  fetch(opts.url)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      if (badge) {
        badge.textContent = engineBadge(data, opts.fallbackVer);
      }
      if (bar) bar.textContent = opts.formatBar(data);
      const engines = Array.isArray(data.engines) ? (data.engines as Array<Record<string, unknown>>) : [];
      grid.innerHTML = engines.map(renderPillarTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

let activeTraceSource: EventSource | null = null;

function hydrateAllScorecards(root: HTMLElement): void {
  hydrateVersionEngines(root, {
    url: "/api/frontier/v9",
    badgeId: "#v9-verdict-badge",
    barId: "#v9-telemetry-bar",
    gridId: "#v9-engines-grid",
    fallbackVer: "9.0.0",
    formatBar: (d) => {
      const t = (d.telemetry ?? {}) as Record<string, unknown>;
      return `${String(d.adr ?? "ADR-0034")} · Fuzz: ${String(t.fuzzRuns ?? 0)} (${String(t.crashesMinimized ?? 0)} minimized) · Harness Audits: ${String(t.harnessAudits ?? 0)} · Z3 Guards Proved: ${String(t.guardsProvedZ3 ?? 0)} · ExpGraph: ${String(t.expGraphNodes ?? 0)} nodes · Blame: ${String(t.counterfactualReports ?? 0)}`;
    },
  });
  hydrateVersionEngines(root, {
    url: "/api/frontier/v8",
    badgeId: "#v8-verdict-badge",
    barId: "#v8-telemetry-bar",
    gridId: "#v8-engines-grid",
    fallbackVer: "8.0.0",
    formatBar: (d) =>
      `${String(d.adr ?? "ADR-0033")} · ${String(d.generation ?? "beyond-late-2026-frontier")} · Seal: ${String(d.pqSignatureScheme ?? "Ed25519")}`,
  });
  hydrateAutonomyV7(root);
  hydrateAutonomyV6(root);
  hydrateAutonomyV5(root);
}

export function wireHitlAndTracePanel(root: HTMLElement): void {
  hydrateAllScorecards(root);
  const out = root.querySelector<HTMLElement>("#hitl-trace-output");
  if (!out) return;
  wireHitlButtons(root, out);
  if (activeTraceSource) {
    activeTraceSource.close();
    activeTraceSource = null;
  }
  if (typeof EventSource === "function") {
    try {
      const es = new EventSource("/api/frontier/trace-stream");
      activeTraceSource = es;
      const onMsg = (ev: MessageEvent) => {
        try {
          const frame = JSON.parse(String(ev.data)) as { ts?: string; summary?: string };
          appendTraceLine(out, `${frame.ts?.slice(11, 19) ?? ""} ${frame.summary ?? ""}`.trim());
        } catch {
          appendTraceLine(out, String(ev.data));
        }
      };
      es.addEventListener("trace", onMsg as EventListener);
      es.addEventListener("hitl", onMsg as EventListener);
      es.addEventListener("heartbeat", onMsg as EventListener);
      return;
    } catch {
      /* fallback below */
    }
  }
  out.textContent = "Trace stream ready (EventSource unavailable in this environment).";
}
