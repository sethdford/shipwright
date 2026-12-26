/**
 * Shipwright v13.0–v15.0 Control Plane Studio Cards (`ADR-0038`, `ADR-0039`, `ADR-0040`).
 * Renders live AI-Research Verified Autonomy (v13), Lean 4 & Machine-Level TCB (v14),
 * and Closed-Loop Lean 4 <-> Rust CIC + Intel CET/Hermetic + WOTS-SHA256-w16 Receipts (v15).
 */
import { engineBadge, hydrateScorecard, renderScorecard } from "./scorecard";

function renderV19Card(): string {
  return renderScorecard({ attr: "data-autonomy-v19", title: "v19/v20.0 20 Frontier Moonshots &amp; Project Groundtruth (Silicon, STARK/FRI, eBPF, C2SP, AST Graph &amp; Live Bandit)", badge: ["v19-verdict-badge", "v19.0 Loading…"], bar: ["v19-telemetry-bar", "Reading live ADR-0073 telemetry: Moonshots Verified, AST Blast-Radius Checks &amp; Spec Locks…"], grid: ["v19-engines-grid", "Loading 20 Frontier Moonshots…"] });
}

function renderV18Card(): string {
  return renderScorecard({ attr: "data-autonomy-v18", title: "v18.0 Unbounded k-Induction+Lean4, Rust 255-bit ZK Circuits, RFC 6962 Enclave &amp; Proof-Carrying Autopilot", badge: ["v18-verdict-badge", "v18.0 Loading…"], bar: ["v18-telemetry-bar", "Reading live ADR-0043 telemetry: Unbounded k-Induction+Lean4, Rust zk-prover-rs, RFC 6962 + Enclave Quotes, Assume-Guarantee Compose, ddmin Chaos &amp; Autopilot…"], grid: ["v18-engines-grid", "Loading v18.0 Deep-Frontier engines…"] });
}

function renderV17Card(): string {
  return renderScorecard({ attr: "data-autonomy-v17", title: "v17.0 Distributed Protocol BMC, Zero-Knowledge Compliance, Runtime Guard &amp; Proof Mesh", badge: ["v17-verdict-badge", "v17.0 Loading…"], bar: ["v17-telemetry-bar", "Reading live ADR-0042 telemetry: Distributed Protocol BMC, ZK Selective Disclosure, Rust runtime-guard-rs, Enterprise Connectors, Liskov Contract Prover &amp; Federated Mesh…"], grid: ["v17-engines-grid", "Loading v17.0 Distributed &amp; Federated Frontier engines…"] });
}

function renderV16Card(): string {
  return renderScorecard({ attr: "data-autonomy-v16", title: "v16.0 Universal Formally Verified Control Plane — 6 Enterprise Domain Packs", badge: ["v16-verdict-badge", "v16.0 Loading…"], bar: ["v16-telemetry-bar", "Reading live ADR-0041 telemetry: Ops/AIOps, Data PII IFC, IaC/FinOps, Zero-Trust Supply-Chain, Zero-Downtime Migrations &amp; Regulated Compliance…"], grid: ["v16-engines-grid", "Loading v16.0 Universal Control Plane Enterprise Packs…"] });
}

export function renderV13ToV15Cards(): string {
  return [
    renderV19Card(),
    renderV18Card(),
    renderV17Card(),
    renderV16Card(),
    renderScorecard({ attr: "data-autonomy-v15", title: "v15.0 Closed-Loop Lean 4 ↔ Rust CIC, Intel CET/Hermetic &amp; WOTS-SHA256-w16 Receipts", badge: ["v15-verdict-badge", "v15.0 Loading…"], bar: ["v15-telemetry-bar", "Reading live ADR-0040 closed-loop telemetry: Lean 4 → Rust CIC bridge, CET/Hermetic sandbox &amp; signed PQ machine receipts…"], grid: ["v15-engines-grid", "Loading v15.0 Closed-Loop Machine-Verified engines…"] }),
    renderScorecard({ attr: "data-autonomy-v14", title: "v14.0 Lean 4 Machine-Checked TCB &amp; Machine-Level Verification", badge: ["v14-verdict-badge", "v14.0 Loading…"], bar: ["v14-telemetry-bar", "Reading live ADR-0039 telemetry: Rust CIC, 25 Lean 4 theorems, QF_BV + LRAT, ELF64, seccomp-bpf &amp; Native Rust TCB…"], grid: ["v14-engines-grid", "Loading v14.0 Lean 4 &amp; Machine-Level TCB engines…"] }),
    renderScorecard({ attr: "data-autonomy-v13", title: "v13.0 AI-Research Verified Autonomy Control Plane", badge: ["v13-verdict-badge", "v13.0 Loading…"], bar: ["v13-telemetry-bar", "Reading live ADR-0038 telemetry: Honesty Lock, Z3 #probe, B1–B8 Claim Gate, Rust Dual-Kernel LRAT &amp; DRO TailCVaR…"], grid: ["v13-engines-grid", "Loading v13.0 AI-Research engines…"] }),
  ].join("");
}

function formatV19Telemetry(t: Record<string, unknown>): string {
  return [
    `Moonshots Verified: ${String(t.moonshotsVerified ?? 0)}`,
    `AST Blast-Radius Checks: ${String(t.blastRadiusChecks ?? 0)}`,
    `Spec Locks Verified: ${String(t.specLocksVerified ?? 0)}`,
  ].join(" · ");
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
  const disk = t.lastReceiptVerifiedOnDisk === true ? "file on disk" : "not yet signed";
  return [
    `Lean4→CIC Bridges: ${String(t.lean4CicBridgesVerified ?? 0)} (${String(t.lean4CicTheoremsRechecked ?? 0)} thms)`,
    `CET Audits: ${String(t.cetBinariesAudited ?? 0)}`,
    `Hermetic Sandboxes: ${String(t.hermeticSandboxesVerified ?? 0)}`,
    `Receipts: ${String(t.machineReceiptsSigned ?? 0)} (${disk}, sha=${digest})`,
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
    `Honesty Locks: ${String(t.specLocksVerified ?? 0)}`,
    `Gate Mutants Killed: ${String(t.liveGateMutationsKilled ?? 0)}`,
    `Z3 Probes: ${String(t.statementProbesRun ?? 0)}`,
    `LRAT Verified: ${String(t.lratProofsVerified ?? 0)}`,
    `DRO Certified: ${String(t.droBoundsCertified ?? 0)}`,
  ].join(" · ");
}

export function hydrateV13ToV15Cards(root: HTMLElement): void {
  const cards: ReadonlyArray<
    [string, string, string, (t: Record<string, unknown>) => string]
  > = [
    ["v19", "/api/frontier/v19", "20.0.0", formatV19Telemetry],
    ["v18", "/api/frontier/v18", "18.0.0", formatV18Telemetry],
    ["v17", "/api/frontier/v17", "17.0.0", formatV17Telemetry],
    ["v16", "/api/frontier/v16", "16.0.0", formatV16Telemetry],
    ["v15", "/api/frontier/v15", "15.0.0", formatV15Telemetry],
    ["v14", "/api/frontier/v14", "14.0.0", formatV14Telemetry],
    ["v13", "/api/frontier/v13", "13.0.0", formatV13Telemetry],
  ];
  for (const [prefix, url, version, telemetry] of cards) {
    hydrateScorecard(root, {
      url,
      ids: { badge: `${prefix}-verdict-badge`, bar: `${prefix}-telemetry-bar`, grid: `${prefix}-engines-grid` },
      badge: (data) => engineBadge(data, version),
      bar: (data) => telemetry((data.telemetry ?? {}) as Record<string, unknown>),
      tiles: "engines",
      commands: true,
    });
  }
}
