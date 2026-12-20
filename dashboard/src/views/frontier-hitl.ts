import { escapeHtml } from "../core/helpers";

export function renderHitlAndTraceCard(): string {
  return (
    `<div class="frontier-card frontier-wide" data-autonomy-v8="1">` +
    `<div class="frontier-card-head"><h3>v8.0 Beyond-Late-2026-Frontier &amp; Hybrid Post-Quantum Control Plane</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="v8-verdict-badge">v8.0 Loading…</span></div>` +
    `<div id="v8-telemetry-bar" class="frontier-meta" style="margin-top:6px;font-size:12px">Reading live ADR-0033 engines, PASAC 5-layer BAS, SGVR clarity &amp; WOTS-SHA256 PQ attestations…</div>` +
    `<div id="v8-engines-grid" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">Loading v8.0 Beyond-Frontier engines…</div></div>` +
    `<div class="frontier-card frontier-wide" data-autonomy-v7="1">` +
    `<div class="frontier-card-head"><h3>v7.0 Zero-Human-Review &amp; &lt;250-LOC PCC Kernel</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="v7-verdict-badge">v7.0 Loading…</span></div>` +
    `<div id="v7-telemetry-bar" class="frontier-meta" style="margin-top:6px;font-size:12px">Reading live PCC kernel verdicts, Shadow-Twin equivalence &amp; Progressive Canary telemetry…</div>` +
    `<div id="v7-pillars-grid" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">Loading v7.0 Zero-Human-Review pillars…</div></div>` +
    `<div class="frontier-card frontier-wide" data-autonomy-v6="1">` +
    `<div class="frontier-card-head"><h3>v6.0 Beyond-the-Frontier Control Plane</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="v6-tier-badge">v6.0 Loading…</span></div>` +
    `<div id="v6-telemetry-bar" class="frontier-meta" style="margin-top:6px;font-size:12px">Reading live MGM archive, RefineAct guard audit &amp; SAGE self-play telemetry…</div>` +
    `<div id="v6-pillars-grid" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">Loading v6.0 pillars…</div></div>` +
    `<div class="frontier-card frontier-wide" data-autonomy-v5="1">` +
    `<div class="frontier-card-head"><h3>v5.0 AI-Led Autonomy Command</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="v5-maturity-badge">Level 5 Factory</span></div>` +
    `<div id="v5-pillars-grid" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">Loading v5 formal proofs, SRE triggers, spec-sync, immune &amp; merge-train…</div></div>` +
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
    `</div>` +
    `<pre id="hitl-trace-output" class="frontier-code">Connecting to /api/frontier/trace-stream…</pre></div>`
  );
}

function renderPillarTile(p: Record<string, unknown>): string {
  const label = escapeHtml(String(p.label ?? p.name ?? ""));
  const detail = escapeHtml(String(p.detail ?? ""));
  const status = String(p.status ?? "active");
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

function formatV7Telemetry(data: Record<string, unknown>): string {
  return [
    `Z3 Theorems: ${String(data.z3Theorems ?? 6)}/6 (incl. PCC-001)`,
    `PCC Kernel: <${String(data.pccKernelMaxLoc ?? 250)} LOC (${String(data.pccGates ?? 8)} gates)`,
    `Verdicts: ${String(data.recordedPccVerdicts ?? 0)} (${String(data.autoMergeRatePct ?? 100)}% auto-merge)`,
    `SatisFix: ${String(data.satisfixAvgCoveragePct ?? 100)}%`,
    `Shadow Eq: ${String(data.shadowEquivalencePct ?? 100)}%`,
    `Canary: ${String(data.canaryStagePct ?? 100)}%`,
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
        badge.textContent = `v${String(data.version ?? "7.0.0")} · ${String(data.zeroReviewReadinessPct ?? 100)}% Ready`;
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
      if (badge) badge.textContent = `Level ${String(data.maturityLevel ?? 5)} (${String(data.scorePct ?? 100)}%)`;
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

function hydrateAutonomyV8(root: HTMLElement): void {
  const badge = root.querySelector<HTMLElement>("#v8-verdict-badge");
  const bar = root.querySelector<HTMLElement>("#v8-telemetry-bar");
  const grid = root.querySelector<HTMLElement>("#v8-engines-grid");
  if (!grid || typeof fetch !== "function") return;
  fetch("/api/frontier/v8")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      if (badge) {
        badge.textContent = `v${String(data.version ?? "8.0.0")} · ${String(data.enginesActive ?? 6)}/${String(data.totalEngines ?? 6)} Active`;
      }
      if (bar) {
        bar.textContent = `${String(data.adr ?? "ADR-0033")} · ${String(data.generation ?? "beyond-late-2026-frontier")} · PQ: ${String(data.pqSignatureScheme ?? "hybrid_pq_v1")}`;
      }
      const engines = Array.isArray(data.engines)
        ? (data.engines as Array<Record<string, unknown>>)
        : [];
      grid.innerHTML = engines.map(renderPillarTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

let activeTraceSource: EventSource | null = null;

export function wireHitlAndTracePanel(root: HTMLElement): void {
  hydrateAutonomyV8(root);
  hydrateAutonomyV7(root);
  hydrateAutonomyV6(root);
  hydrateAutonomyV5(root);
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
