import { escapeHtml } from "../core/helpers";
import { engineBadge, hydrateScorecard, renderScorecard, type ScorecardSource } from "./scorecard";

export function renderHitlAndTraceCard(): string {
  return [
    renderScorecard({ attr: "data-autonomy-v9", title: "v9.0 Post-Late-2026-Frontier Control Plane", badge: ["v9-verdict-badge", "v9.0 Loading…"], bar: ["v9-telemetry-bar", "Reading live ADR-0034 engines: SWE-Fuzz, HarnessTax, ExpGraph, Z3 Guards, Counterfactual Credit &amp; AlphaEvolve…"], grid: ["v9-engines-grid", "Loading v9.0 Post-Frontier engines…"] }),
    renderScorecard({ attr: "data-autonomy-v8", title: "v8.0 Beyond-Late-2026-Frontier &amp; Hybrid Post-Quantum Control Plane", badge: ["v8-verdict-badge", "v8.0 Loading…"], bar: ["v8-telemetry-bar", "Reading live ADR-0033 engines, PASAC 5-layer BAS, SGVR clarity &amp; sealed receipts…"], grid: ["v8-engines-grid", "Loading v8.0 Beyond-Frontier engines…"] }),
    renderScorecard({ attr: "data-autonomy-v7", title: "v7.0 Zero-Human-Review &amp; &lt;250-LOC PCC Kernel", badge: ["v7-verdict-badge", "v7.0 Loading…"], bar: ["v7-telemetry-bar", "Reading live PCC kernel verdicts, Shadow-Twin equivalence &amp; Progressive Canary telemetry…"], grid: ["v7-pillars-grid", "Loading v7.0 Zero-Human-Review pillars…"] }),
    renderScorecard({ attr: "data-autonomy-v6", title: "v6.0 Beyond-the-Frontier Control Plane", badge: ["v6-tier-badge", "v6.0 Loading…"], bar: ["v6-telemetry-bar", "Reading live MGM archive, RefineAct guard audit &amp; SAGE self-play telemetry…"], grid: ["v6-pillars-grid", "Loading v6.0 pillars…"] }),
    renderScorecard({ attr: "data-autonomy-v5", title: "v5.0 AI-Led Autonomy Command", badge: ["v5-maturity-badge", "Loading…"], grid: ["v5-pillars-grid", "Loading v5 formal proofs, SRE triggers, spec-sync, immune &amp; merge-train…"] }),
    `<div class="frontier-card frontier-wide" data-hitl-panel="1">` +
      `<div class="frontier-card-head"><h3>Interactive HITL Governance &amp; Live Agent Trace</h3>` +
      `<span class="frontier-pill" data-tone="ok" id="hitl-stream-badge">SSE Live</span></div>` +
      `<div class="a2a-controls">` +
      `<input id="hitl-issue-input" type="text" placeholder="Issue #" aria-label="Issue, such as 5 or owner/name#5" style="width:92px" />` +
      `<input id="hitl-reason-input" type="text" placeholder="Reason, or the change you ask for" aria-label="Reason, or the change you ask for" style="flex:1;min-width:160px" />` +
      `<button type="button" class="btn-primary" data-hitl-action="approve">Approve</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="request_changes">Request Changes</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="rollback_canary">Rollback Canary</button>` +
      `<button type="button" class="btn-danger" data-hitl-action="kill_switch">Kill Switch</button>` +
      `</div><pre id="hitl-trace-output" class="frontier-code">Connecting to /api/frontier/trace-stream…</pre></div>`,
  ].join("");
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
      // The brake in the header asks first, and is the one place that releases what it stopped.
      if (action === "kill_switch") return document.getElementById("emergency-brake")?.click();
      const typed = (reasonEl?.value || "").trim();
      if (action === "request_changes" && !typed) return appendTraceLine(out, "[HITL] Write the change you ask for first");
      const reason = typed || `Operator clicked ${action}`;
      const issue = issueEl?.value.trim() || undefined;
      fetch("/api/frontier/hitl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, issue, reason }),
      })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return (await r.json()) as Record<string, unknown>;
        })
        .then((res: Record<string, unknown>) => {
          appendTraceLine(out, `[HITL] ${String(res.action ?? action)} → ${String(res.outcome ?? res.error ?? res.status)}`);
        })
        .catch((err: unknown) => {
          appendTraceLine(out, `[HITL error] ${String(err)}`);
        });
    });
  }
}

/** How the cards of v5 to v9 say what their address answered. */
const SCORECARDS: readonly ScorecardSource[] = [
  {
    url: "/api/frontier/v9",
    ids: { badge: "v9-verdict-badge", bar: "v9-telemetry-bar", grid: "v9-engines-grid" },
    badge: (d) => engineBadge(d, "9.0.0"),
    bar: (d) => {
      const t = (d.telemetry ?? {}) as Record<string, unknown>;
      return `${String(d.adr ?? "ADR-0034")} · Fuzz: ${String(t.fuzzRuns ?? 0)} (${String(t.crashesMinimized ?? 0)} minimized) · Harness Audits: ${String(t.harnessAudits ?? 0)} · Z3 Guards Proved: ${String(t.guardsProvedZ3 ?? 0)} · ExpGraph: ${String(t.expGraphNodes ?? 0)} nodes · Blame: ${String(t.counterfactualReports ?? 0)}`;
    },
    tiles: "engines",
  },
  {
    url: "/api/frontier/v8",
    ids: { badge: "v8-verdict-badge", bar: "v8-telemetry-bar", grid: "v8-engines-grid" },
    badge: (d) => engineBadge(d, "8.0.0"),
    bar: (d) =>
      `${String(d.adr ?? "ADR-0033")} · ${String(d.generation ?? "beyond-late-2026-frontier")} · Seal: ${String(d.pqSignatureScheme ?? "Ed25519")}`,
    tiles: "engines",
  },
  {
    url: "/api/frontier/v7",
    ids: { badge: "v7-verdict-badge", bar: "v7-telemetry-bar", grid: "v7-pillars-grid" },
    badge: (d) => `v${String(d.version ?? "7.0.0")} · ${String(d.recordedPccVerdicts ?? 0)} verdict(s)`,
    bar: formatV7Telemetry,
    tiles: "pillars",
  },
  {
    url: "/api/frontier/v6",
    ids: { badge: "v6-tier-badge", bar: "v6-telemetry-bar", grid: "v6-pillars-grid" },
    badge: (d) =>
      `v6.0 · ${String(d.activePillars ?? 0)}/${String(d.installedPillars ?? 5)} Observed (${String(d.scorePct ?? 0)}%)`,
    bar: formatV6Telemetry,
    tiles: "pillars",
  },
  {
    url: "/api/frontier/autonomy-v5",
    ids: { badge: "v5-maturity-badge", grid: "v5-pillars-grid" },
    badge: (d) => `${String(d.activePillars ?? 0)}/${String(d.installedPillars ?? 5)} Observed`,
    tiles: "pillars",
  },
];

let activeTraceSource: EventSource | null = null;

export function closeHitlStream(): void {
  if (activeTraceSource) {
    activeTraceSource.close();
    activeTraceSource = null;
  }
}

function setStreamBadge(badge: HTMLElement | null, tone: string, text: string): void {
  if (!badge) return;
  badge.setAttribute("data-tone", tone);
  badge.textContent = text;
}

export function wireHitlAndTracePanel(root: HTMLElement): void {
  for (const card of SCORECARDS) hydrateScorecard(root, card);
  const out = root.querySelector<HTMLElement>("#hitl-trace-output");
  if (!out) return;
  wireHitlButtons(root, out);
  closeHitlStream();
  const badge = root.querySelector<HTMLElement>("#hitl-stream-badge");
  if (typeof EventSource === "function") {
    try {
      const es = new EventSource("/api/frontier/trace-stream");
      activeTraceSource = es;
      const onMsg = (ev: MessageEvent) => {
        setStreamBadge(badge, "ok", "SSE Live");
        try {
          const frame = JSON.parse(String(ev.data)) as { ts?: string; summary?: string };
          appendTraceLine(out, `${frame.ts?.slice(11, 19) ?? ""} ${frame.summary ?? ""}`.trim());
        } catch {
          appendTraceLine(out, String(ev.data));
        }
      };
      es.onerror = () => setStreamBadge(badge, "warn", "SSE Reconnecting");
      es.addEventListener("trace", onMsg as EventListener);
      es.addEventListener("hitl", onMsg as EventListener);
      es.addEventListener("heartbeat", onMsg as EventListener);
      return;
    } catch {
      /* fallback below */
    }
  }
  setStreamBadge(badge, "muted", "SSE Unavailable");
  out.textContent = "Trace stream ready (EventSource unavailable in this environment).";
}
