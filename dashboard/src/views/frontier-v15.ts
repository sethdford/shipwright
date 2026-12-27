/**
 * Shipwright v13.0–v15.0 Control Plane Studio Cards (`ADR-0038`, `ADR-0039`, `ADR-0040`).
 * Renders live AI-Research Verified Autonomy (v13), Lean 4 & Machine-Level TCB (v14),
 * and Closed-Loop Lean 4 <-> Rust CIC + Intel CET/Hermetic + WOTS-SHA256-w16 Receipts (v15).
 */
import { engineBadge, hydrateScorecard, renderScorecard } from "./scorecard";

export function renderV13ToV15Cards(): string {
  return [
    renderScorecard({ attr: "data-autonomy-v15", title: "v15.0 Closed-Loop Lean 4 ↔ Rust CIC, Intel CET &amp; WOTS-SHA256-w16 Receipts", badge: ["v15-verdict-badge", "v15.0 Loading…"], bar: ["v15-telemetry-bar", "Reading live ADR-0040 closed-loop telemetry: Lean 4 → Rust CIC bridge, CET audits &amp; signed PQ machine receipts…"], grid: ["v15-engines-grid", "Loading v15.0 Closed-Loop Machine-Verified engines…"] }),
    renderScorecard({ attr: "data-autonomy-v14", title: "v14.0 Lean 4 Machine-Checked TCB &amp; Machine-Level Verification", badge: ["v14-verdict-badge", "v14.0 Loading…"], bar: ["v14-telemetry-bar", "Reading live ADR-0039 telemetry: Rust CIC, 25 Lean 4 theorems, QF_BV + LRAT, ELF64 &amp; Native Rust TCB…"], grid: ["v14-engines-grid", "Loading v14.0 Lean 4 &amp; Machine-Level TCB engines…"] }),
    renderScorecard({ attr: "data-autonomy-v13", title: "v13.0 AI-Research Verified Autonomy Control Plane", badge: ["v13-verdict-badge", "v13.0 Loading…"], bar: ["v13-telemetry-bar", "Reading live ADR-0038 telemetry: live gate mutations, Rust Dual-Kernel LRAT &amp; invariant probes…"], grid: ["v13-engines-grid", "Loading v13.0 AI-Research engines…"] }),
  ].join("");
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
    `Native TCB: ${String(t.nativeTcbChecks ?? 0)}`,
  ].join(" · ");
}

function formatV13Telemetry(t: Record<string, unknown>): string {
  return [
    `Gate Mutants Killed: ${String(t.liveGateMutationsKilled ?? 0)}`,
    `LRAT Verified: ${String(t.lratProofsVerified ?? 0)}`,
    `Invariant Probes: ${String(t.invariantProbesPassed ?? 0)}`,
  ].join(" · ");
}

export function hydrateV13ToV15Cards(root: HTMLElement): void {
  const cards: ReadonlyArray<
    [string, string, string, (t: Record<string, unknown>) => string]
  > = [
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
