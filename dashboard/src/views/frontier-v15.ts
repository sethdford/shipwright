/**
 * Shipwright v13.0–v15.0 Control Plane Studio Cards (`ADR-0038`, `ADR-0039`, `ADR-0040`).
 * Renders live AI-Research Verified Autonomy (v13), Lean 4 & Machine-Level TCB (v14),
 * and Closed-Loop Lean 4 <-> Rust CIC + Intel CET/Hermetic + WOTS-SHA256-w16 Receipts (v15).
 */
import { escapeHtml } from "../core/helpers";

function renderCardShell(
  attr: string,
  title: string,
  badgeId: string,
  badgeText: string,
  barId: string,
  barFallback: string,
  gridId: string,
  gridFallback: string,
): string {
  return (
    `<div class="frontier-card frontier-wide" ${attr}="1">` +
    `<div class="frontier-card-head"><h3>${title}</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="${badgeId}">${badgeText}</span></div>` +
    `<div id="${barId}" class="frontier-meta" style="margin-top:6px;font-size:12px">${barFallback}</div>` +
    `<div id="${gridId}" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">${gridFallback}</div></div>`
  );
}

function renderEngineTile(e: Record<string, unknown>): string {
  const name = escapeHtml(String(e.name ?? e.label ?? ""));
  const detail = escapeHtml(String(e.detail ?? ""));
  const cmd = e.command ? `<code style="font-size:10px;opacity:0.8">${escapeHtml(String(e.command))}</code>` : "";
  const isActive = String(e.status ?? "active") === "active";
  const color = isActive ? "var(--ok,#4ade80)" : "var(--text-muted,#94a3b8)";
  return (
    `<div style="display:flex;flex-direction:column;gap:3px;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2,rgba(255,255,255,0.03))">` +
    `<span style="font-size:12px;font-weight:600;color:${color}">${isActive ? "✓" : "○"} ${name}</span>` +
    `${cmd}<span style="font-size:11px;color:var(--text-muted);line-height:1.35">${detail}</span></div>`
  );
}

function renderV18Card(): string {
  return renderCardShell(
    "data-autonomy-v18",
    "v18.0 Unbounded k-Induction+Lean4, Rust 255-bit ZK Circuits, RFC 6962 Enclave &amp; Proof-Carrying Autopilot",
    "v18-verdict-badge",
    "v18.0 Loading…",
    "v18-telemetry-bar",
    "Reading live ADR-0043 telemetry: Unbounded k-Induction+Lean4, Rust zk-prover-rs, RFC 6962 + Enclave Quotes, Assume-Guarantee Compose, ddmin Chaos &amp; Autopilot…",
    "v18-engines-grid",
    "Loading v18.0 Deep-Frontier engines…",
  );
}

function renderV17Card(): string {
  return renderCardShell(
    "data-autonomy-v17",
    "v17.0 Distributed Protocol BMC, Zero-Knowledge Compliance, Runtime Guard &amp; Proof Mesh",
    "v17-verdict-badge",
    "v17.0 Loading…",
    "v17-telemetry-bar",
    "Reading live ADR-0042 telemetry: Distributed Protocol BMC, ZK Selective Disclosure, Rust runtime-guard-rs, Enterprise Connectors, Liskov Contract Prover &amp; Federated Mesh…",
    "v17-engines-grid",
    "Loading v17.0 Distributed &amp; Federated Frontier engines…",
  );
}

function renderV16Card(): string {
  return renderCardShell(
    "data-autonomy-v16",
    "v16.0 Universal Formally Verified Control Plane — 6 Enterprise Domain Packs",
    "v16-verdict-badge",
    "v16.0 Loading…",
    "v16-telemetry-bar",
    "Reading live ADR-0041 telemetry: Ops/AIOps, Data PII IFC, IaC/FinOps, Zero-Trust Supply-Chain, Zero-Downtime Migrations &amp; Regulated Compliance…",
    "v16-engines-grid",
    "Loading v16.0 Universal Control Plane Enterprise Packs…",
  );
}

export function renderV13ToV15Cards(): string {
  return [
    renderV18Card(),
    renderV17Card(),
    renderV16Card(),
    renderCardShell(
      "data-autonomy-v15",
      "v15.0 Closed-Loop Lean 4 ↔ Rust CIC, Intel CET/Hermetic &amp; WOTS-SHA256-w16 Receipts",
      "v15-verdict-badge",
      "v15.0 Loading…",
      "v15-telemetry-bar",
      "Reading live ADR-0040 closed-loop telemetry: Lean 4 → Rust CIC bridge, CET/Hermetic sandbox &amp; signed PQ machine receipts…",
      "v15-engines-grid",
      "Loading v15.0 Closed-Loop Machine-Verified engines…",
    ),
    renderCardShell(
      "data-autonomy-v14",
      "v14.0 Lean 4 Machine-Checked TCB &amp; Machine-Level Verification",
      "v14-verdict-badge",
      "v14.0 Loading…",
      "v14-telemetry-bar",
      "Reading live ADR-0039 telemetry: Rust CIC, 25 Lean 4 theorems, QF_BV + LRAT, ELF64, seccomp-bpf &amp; Native Rust TCB…",
      "v14-engines-grid",
      "Loading v14.0 Lean 4 &amp; Machine-Level TCB engines…",
    ),
    renderCardShell(
      "data-autonomy-v13",
      "v13.0 AI-Research Verified Autonomy Control Plane",
      "v13-verdict-badge",
      "v13.0 Loading…",
      "v13-telemetry-bar",
      "Reading live ADR-0038 telemetry: Honesty Lock, Z3 #probe, B1–B8 Claim Gate, Rust Dual-Kernel LRAT &amp; DRO TailCVaR…",
      "v13-engines-grid",
      "Loading v13.0 AI-Research engines…",
    ),
  ].join("");
}

function formatV18Telemetry(t: Record<string, unknown>): string {
  return [
    `k-Induction+Lean4: ${String(t.inductiveProofsPassed ?? 0)}`,
    `ZK Circuits: ${String(t.zkCircuitsProved ?? 0)}`,
    `Enclave/RFC6962: ${String(t.enclaveLogsVerified ?? 0)}`,
    `Compose DAGs: ${String(t.compositionsProved ?? 0)}`,
    `Chaos Guards: ${String(t.chaosInvariantsSynthesized ?? 0)}`,
    `Autopilot Loops: ${String(t.autopilotLoopsProved ?? 0)}`,
  ].join(" · ");
}

function formatV17Telemetry(t: Record<string, unknown>): string {
  return [
    `Protocol BMC: ${String(t.protocolProofsPassed ?? 0)}`,
    `ZK Proofs: ${String(t.zkProofsVerified ?? 0)}`,
    `Runtime Guard: ${String(t.runtimeAttestationsPassed ?? 0)}`,
    `Contracts Proved: ${String(t.contractsProved ?? 0)}`,
    `Mesh Handoffs: ${String(t.meshHandoffsVerified ?? 0)}`,
  ].join(" · ");
}

function formatV16Telemetry(t: Record<string, unknown>): string {
  return [
    `Ops/AIOps: ${String(t.opsRemediationsProved ?? 0)}`,
    `Data IFC: ${String(t.dataPipelinesProved ?? 0)}`,
    `IaC/FinOps: ${String(t.iacPlansProved ?? 0)}`,
    `Supply-Chain: ${String(t.supplyChainReleasesProved ?? 0)}`,
    `DB Migrations: ${String(t.migrationsProved ?? 0)}`,
    `Compliance Bundles: ${String(t.complianceBundlesSigned ?? 0)}`,
  ].join(" · ");
}

function formatV15Telemetry(t: Record<string, unknown>): string {
  const digest = typeof t.lastReceiptDigest === "string" ? `${t.lastReceiptDigest.slice(0, 12)}…` : "none";
  const disk = t.lastReceiptVerifiedOnDisk === true ? "verified on disk" : "not yet signed";
  return [
    `Lean4→CIC Bridges: ${String(t.lean4CicBridgesVerified ?? 0)} (${String(t.lean4CicTheoremsRechecked ?? 0)} thms)`,
    `CET Audits: ${String(t.cetBinariesAudited ?? 0)}`,
    `Hermetic Sandboxes: ${String(t.hermeticSandboxesVerified ?? 0)}`,
    `PQ Receipts: ${String(t.machineReceiptsSigned ?? 0)} (${disk}, sha=${digest})`,
  ].join(" · ");
}

function formatV14Telemetry(t: Record<string, unknown>): string {
  return [
    `CIC Proofs: ${String(t.cicProofsChecked ?? 0)}`,
    `Lean 4: ${String(t.leanTheoremsProved ?? 0)} thms (${String(t.leanKernelRuns ?? 0)} runs)`,
    `QF_BV/LRAT: ${String(t.bitvecProofsCertified ?? 0)}/${String(t.lratCertsSynthesized ?? 0)}`,
    `ELF64: ${String(t.elfBinariesVerified ?? 0)}`,
    `seccomp-bpf: ${String(t.seccompBpfProved ?? 0)}`,
    `Native TCB: ${String(t.nativeTcbChecks ?? 0)}`,
  ].join(" · ");
}

function formatV13Telemetry(t: Record<string, unknown>): string {
  return [
    `Honesty Locks: ${String(t.honestyLocksVerified ?? 0)}`,
    `Gate Mutator: ${String(t.gateMutatorRuns ?? 0)}`,
    `Z3 Probes: ${String(t.statementProbesRun ?? 0)}`,
    `LRAT Verified: ${String(t.lratProofsVerified ?? 0)}`,
    `DRO Certified: ${String(t.droTailCertsRun ?? 0)}`,
  ].join(" · ");
}

function hydrateCard(
  root: HTMLElement,
  endpoint: string,
  ids: { badge: string; bar: string; grid: string },
  fallbackVersion: string,
  fmtTelemetry: (t: Record<string, unknown>) => string,
): void {
  const badge = root.querySelector<HTMLElement>(`#${ids.badge}`);
  const bar = root.querySelector<HTMLElement>(`#${ids.bar}`);
  const grid = root.querySelector<HTMLElement>(`#${ids.grid}`);
  if (!grid || typeof fetch !== "function") return;
  fetch(endpoint)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: Record<string, unknown> | null) => {
      if (!data) return;
      const active = String(data.enginesActive ?? 0);
      const total = String(data.totalEngines ?? active);
      if (badge) badge.textContent = `v${String(data.version ?? fallbackVersion)} · ${active}/${total} Active`;
      if (bar) bar.textContent = fmtTelemetry((data.telemetry ?? {}) as Record<string, unknown>);
      const engines = Array.isArray(data.engines) ? (data.engines as Array<Record<string, unknown>>) : [];
      grid.innerHTML = engines.map(renderEngineTile).join("");
    })
    .catch(() => {
      /* keep fallback text */
    });
}

export function hydrateV13ToV15Cards(root: HTMLElement): void {
  const cards: ReadonlyArray<
    [string, string, string, (t: Record<string, unknown>) => string]
  > = [
    ["v18", "/api/frontier/v18", "18.0.0", formatV18Telemetry],
    ["v17", "/api/frontier/v17", "18.0.0", formatV17Telemetry],
    ["v16", "/api/frontier/v16", "18.0.0", formatV16Telemetry],
    ["v15", "/api/frontier/v15", "15.0.0", formatV15Telemetry],
    ["v14", "/api/frontier/v14", "14.0.0", formatV14Telemetry],
    ["v13", "/api/frontier/v13", "13.0.0", formatV13Telemetry],
  ];
  for (const [prefix, url, ver, fmt] of cards) {
    hydrateCard(
      root,
      url,
      { badge: `${prefix}-verdict-badge`, bar: `${prefix}-telemetry-bar`, grid: `${prefix}-engines-grid` },
      ver,
      fmt,
    );
  }
}
