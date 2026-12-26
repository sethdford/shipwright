/**
 * Frontier Control Plane Studio (P0-P4) rendered inside Safety -> Proof & Quality.
 * Renders:
 * 1) SLSA/in-toto Ed25519 Trust Tiers + Exploit-Gated Redteam & MCP Pinning
 * 2) Interactive SVG Pareto Frontier chart (Cost/PR vs Pass Rate vs Mutation Kill)
 * 3) Temporal Code-Failure Graph + Skill Compilation Candidates
 * 4) Closed-Loop OTel Canary SLO Gauge & Holdout Compiler Preview
 * 5) Live Interactive A2A v1.0 JSON-RPC Task Console (POST /a2a)
 */
import { escapeHtml } from "../core/helpers";
import { renderHitlAndTraceCard, wireHitlAndTracePanel } from "./frontier-hitl";
import { hydrateV13ToV15Cards, renderV13ToV15Cards } from "./frontier-v15";

interface ParetoPoint {
  variant: string;
  runs: number;
  passRatePct: number;
  avgMutationKillPct: number | null;
  costPerMergedPrUsd: number;
  paretoOptimal: boolean;
}

interface FailureNode {
  file: string;
  occurrences: number;
  dominantClass: string;
  riskScore: number;
  suggestedSkill?: string;
}

interface FrontierSummary {
  trust: {
    algorithm: string;
    verifiedReceipts: number;
    tiers: Array<{ tier: string; label: string; policy: string }>;
  };
  redteam: {
    status: "clean" | "alert";
    pinnedArtifacts: number;
    driftCount: number;
  };
  evolution: {
    variants: ParetoPoint[];
    paretoFrontier: string[];
    signTestStatus: string;
    hotNodes: FailureNode[];
  };
  otel: {
    totalSpans: number;
    errorSpans: number;
    errorRatePct: number;
    sloThresholdPct: number;
    action: string;
    compiledHoldouts: number;
    sampleTestSnippet: string;
  };
  a2a: {
    protocolVersion: string;
    rpcEndpoint: string;
    cardDigest: string;
    skillCount: number;
    skills: Array<{ id: string; name: string }>;
  };
}

function renderParetoDot(p: ParetoPoint, sx: (c: number) => number, sy: (v: number) => number): string {
  const cx = sx(p.costPerMergedPrUsd).toFixed(1);
  const cy = sy(p.passRatePct).toFixed(1);
  const r = Math.max(6, Math.min(13, Math.round((p.avgMutationKillPct ?? 0) / 8)));
  const fill = p.paretoOptimal ? "var(--sw-accent)" : "var(--sw-text-3)";
  const ring = p.paretoOptimal
    ? `<circle cx="${cx}" cy="${cy}" r="${r + 4}" fill="none" stroke="var(--sw-accent)" stroke-opacity="0.35" stroke-width="2" />`
    : "";
  const tip = `${p.variant}: pass ${p.passRatePct}%, mutKill ${p.avgMutationKillPct === null ? "not measured" : `${p.avgMutationKillPct}%`}, $${p.costPerMergedPrUsd.toFixed(2)}/PR`;
  const labelY = Math.max(14, Number(cy) - r - 6).toFixed(1);
  return (
    `<g class="pareto-dot">${ring}` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="0.9"><title>${escapeHtml(tip)}</title></circle>` +
    `<text x="${cx}" y="${labelY}" text-anchor="middle" class="pareto-label">${escapeHtml(p.variant)}</text></g>`
  );
}

function renderParetoSvg(points: ParetoPoint[]): string {
  const maxCost = Math.max(4, ...points.map((p) => p.costPerMergedPrUsd * 1.15));
  const w = 460;
  const h = 212;
  const pad = { l: 46, r: 38, t: 38, b: 34 };
  const sx = (cost: number) => pad.l + (Math.min(cost, maxCost) / maxCost) * (w - pad.l - pad.r);
  const sy = (pct: number) => pad.t + (h - pad.t - pad.b) - (Math.max(0, Math.min(100, pct)) / 100) * (h - pad.t - pad.b);
  const poly = points
    .filter((p) => p.paretoOptimal)
    .sort((a, b) => a.costPerMergedPrUsd - b.costPerMergedPrUsd)
    .map((p) => `${sx(p.costPerMergedPrUsd).toFixed(1)},${sy(p.passRatePct).toFixed(1)}`)
    .join(" ");
  const dots = points.map((p) => renderParetoDot(p, sx, sy)).join("");
  return (
    `<svg class="pareto-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Pareto Frontier scatter plot of Cost per PR vs Pass Rate">` +
    `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${h - pad.b}" stroke="var(--sw-line)" stroke-opacity="0.45" />` +
    `<line x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}" stroke="var(--sw-line)" stroke-opacity="0.45" />` +
    (poly ? `<polyline points="${poly}" fill="none" stroke="var(--sw-accent)" stroke-dasharray="4 3" stroke-width="1.5" />` : "") +
    dots +
    `<text x="${w / 2}" y="${h - 6}" text-anchor="middle" class="pareto-axis">Cost / Merged PR (USD, lower is better)</text>` +
    `<text x="14" y="${h / 2}" text-anchor="middle" transform="rotate(-90 14 ${h / 2})" class="pareto-axis">Pass Rate %</text></svg>`
  );
}

function pinState(r: FrontierSummary["redteam"]): string {
  if (r.driftCount > 0) return `${r.driftCount} drift alert(s)`;
  return r.pinnedArtifacts > 0 ? "Pins OK" : "Nothing pinned";
}

function renderTrustAndRedteam(d: FrontierSummary): string {
  const tiers = d.trust.tiers
    .map(
      (t) =>
        `<div class="frontier-tier"><span class="frontier-tier-tag">${escapeHtml(t.tier)}</span>` +
        `<strong>${escapeHtml(t.label)}</strong><span class="frontier-muted">${escapeHtml(t.policy)}</span></div>`,
    )
    .join("");
  const tone = d.redteam.status === "clean" ? "ok" : "danger";
  return (
    `<div class="frontier-card">` +
    `<div class="frontier-card-head"><h3>SLSA Trust &amp; Exploit-Gated Redteam</h3>` +
    `<span class="frontier-pill" data-tone="${tone}">${pinState(d.redteam)}</span></div>` +
    `<div class="frontier-kpis">` +
    `<div><span>Signing</span><strong>${escapeHtml(d.trust.algorithm.toUpperCase())}</strong></div>` +
    `<div><span>Attestations</span><strong>${d.trust.verifiedReceipts}</strong></div>` +
    `<div><span>MCP/Skill Pins</span><strong>${d.redteam.pinnedArtifacts}</strong></div>` +
    `</div><div class="frontier-tiers">${tiers}</div></div>`
  );
}

function renderEvolutionAndGraph(d: FrontierSummary): string {
  const nodes =
    d.evolution.hotNodes.length > 0
      ? d.evolution.hotNodes
          .map(
            (n) =>
              `<div class="failure-node"><div class="failure-node-meta"><code>${escapeHtml(n.file)}</code>` +
              `<span class="frontier-muted">${n.occurrences}x ${escapeHtml(n.dominantClass)}</span></div>` +
              `<div class="failure-bar"><span style="width:${n.riskScore}%"></span></div>` +
              (n.suggestedSkill ? `<span class="skill-chip">Compile skill: ${escapeHtml(n.suggestedSkill)}</span>` : "") +
              `</div>`,
          )
          .join("")
      : '<p class="frontier-muted">No failed runs recorded.</p>';
  return (
    `<div class="frontier-card frontier-wide">` +
    `<div class="frontier-card-head"><h3>Self-Evolving Harness Pareto Frontier &amp; Temporal Failure Graph</h3>` +
    `<span class="frontier-pill" data-tone="ok">${escapeHtml(d.evolution.paretoFrontier.join(" · ") || "no data")}</span></div>` +
    `<p class="frontier-muted">${escapeHtml(d.evolution.signTestStatus)}</p>` +
    `<div class="frontier-split"><div class="pareto-wrap">${renderParetoSvg(d.evolution.variants)}</div>` +
    `<div class="failure-graph-wrap"><h4>Temporal Failure Hotspots</h4>${nodes}</div></div></div>`
  );
}

function renderOtelAndA2A(d: FrontierSummary): string {
  const sloTone = d.otel.action === "hold_stable" ? "ok" : "danger";
  const barPct = Math.min(100, Math.round((d.otel.errorRatePct / Math.max(1, d.otel.sloThresholdPct)) * 100));
  const skillOpts = d.a2a.skills
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.id)} — ${escapeHtml(s.name)}</option>`)
    .join("");
  return (
    `<div class="frontier-card">` +
    `<div class="frontier-card-head"><h3>Closed-Loop OTel Canary SLO &amp; Holdouts</h3>` +
    `<span class="frontier-pill" data-tone="${sloTone}">${escapeHtml(d.otel.action)}</span></div>` +
    `<div class="frontier-kpis">` +
    `<div><span>Error Rate</span><strong>${d.otel.errorRatePct}%</strong></div>` +
    `<div><span>SLO Cap</span><strong>${d.otel.sloThresholdPct}%</strong></div>` +
    `<div><span>Spans</span><strong>${d.otel.totalSpans}</strong></div>` +
    `<div><span>Holdouts</span><strong>${d.otel.compiledHoldouts}</strong></div>` +
    `</div>` +
    `<div class="slo-meter" aria-label="SLO error budget usage"><span data-tone="${sloTone}" style="width:${barPct}%"></span></div>` +
    `<pre class="frontier-code">${escapeHtml(d.otel.sampleTestSnippet)}</pre></div>` +
    `<div class="frontier-card" data-a2a-console="1">` +
    `<div class="frontier-card-head"><h3>A2A v${escapeHtml(d.a2a.protocolVersion)} Live Task Console</h3>` +
    `<code class="proof-sha" title="Agent Card SHA-256">${escapeHtml(d.a2a.cardDigest.slice(0, 12))}…</code></div>` +
    `<p class="frontier-muted">Endpoint: <code>POST /a2a</code> · ${d.a2a.skillCount} discoverable skills</p>` +
    `<div class="a2a-controls"><select id="a2a-skill-select" aria-label="A2A skill">${skillOpts}</select>` +
    `<button type="button" id="a2a-send-btn" class="btn-primary">Dispatch A2A Task</button></div>` +
    `<textarea id="a2a-text" rows="3" aria-label="Task text" placeholder="What to build or check. autonomous-pipeline files it as an issue and builds it."></textarea>` +
    `<pre id="a2a-console-output" class="frontier-code">Ready. Dispatch A2A Task sends the text to POST /a2a (JSON-RPC 2.0).</pre></div>`
  );
}

function wireA2AConsole(root: HTMLElement): void {
  const btn = root.querySelector<HTMLButtonElement>("#a2a-send-btn");
  const select = root.querySelector<HTMLSelectElement>("#a2a-skill-select");
  const input = root.querySelector<HTMLTextAreaElement>("#a2a-text");
  const out = root.querySelector<HTMLElement>("#a2a-console-output");
  if (!btn || !select || !input || !out) return;
  btn.addEventListener("click", () => {
    const skill = select.value;
    const text = input.value.trim();
    if (text === "" && skill !== "model-roi") {
      out.textContent = `Write what ${skill} should work on first.`;
      return;
    }
    out.textContent = `Dispatching JSON-RPC tasks/send (${skill})…`;
    fetch("/a2a", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `ui-${Date.now()}`,
        method: "tasks/send",
        params: { skill, message: { parts: [{ type: "text", text }] } },
      }),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((res: unknown) => {
        out.textContent = JSON.stringify(res, null, 2).slice(0, 700);
      })
      .catch((err: unknown) => {
        out.textContent = `A2A dispatch error: ${String(err)}`;
      });
  });
}

/** Mounts the Frontier Control Plane Studio inside #panel-quality. */
export function mountFrontierStudio(hostPanel: HTMLElement | null): void {
  if (!hostPanel || typeof fetch !== "function") return;
  let slot = hostPanel.querySelector<HTMLElement>("[data-frontier-studio]");
  if (!slot) {
    slot = document.createElement("section");
    slot.setAttribute("data-frontier-studio", "1");
    slot.className = "frontier-studio";
    slot.innerHTML =
      `<div class="frontier-studio-header"><div><h2 class="section-label">Frontier Control Plane (v5.0–v20.0)</h2>` +
      `<p class="frontier-muted">Project Groundtruth &amp; 20 Frontier Moonshots: Syntax-Aware AST World Model, Closed-Loop Live Bandit, Silicon/STARK/eBPF/C2SP TCB &amp; Universal Verified Control Plane.</p></div></div>` +
      `<div class="frontier-grid" data-frontier-p0p4="1"></div>` +
      `<div class="frontier-grid" data-frontier-versions="1">${renderV13ToV15Cards()}${renderHitlAndTraceCard()}</div>`;
    hostPanel.prepend(slot);
    hydrateV13ToV15Cards(slot);
    wireHitlAndTracePanel(slot);
  }
  const p0p4Slot = slot.querySelector<HTMLElement>("[data-frontier-p0p4]");
  const target = slot;
  fetch("/api/frontier/summary")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: FrontierSummary | null) => {
      if (!data || !p0p4Slot) return;
      p0p4Slot.innerHTML = `${renderEvolutionAndGraph(data)}${renderTrustAndRedteam(data)}${renderOtelAndA2A(data)}`;
      wireA2AConsole(target);
    })
    .catch(() => {
      // Progressive enhancement: v5.0-v15.0 scorecards remain mounted
    });
}
