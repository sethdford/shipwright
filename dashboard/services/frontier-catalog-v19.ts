/**
 * Shipwright v19.0 (ADR-0073): Catalog of all 20 Frontier Moonshots for GET /api/frontier/v19.
 */
import type { FrontierVersion } from "./frontier-catalog.js";

export const V19_MOONSHOTS_VERSION: FrontierVersion = {
  version: "v19",
  facts: {
    adr: "ADR-0073",
    generation: "20-frontier-moonshots",
    waves: 4,
  },
  counters: ["moonshotsVerified", "blastRadiusChecks", "specLocksVerified"],
  engines: [
    { id: "M01", name: "M1: Silicon-Rooted Remote Attestation", pillar: "wave-1-tcb", command: "shipwright moonshots demo --wave 1 --json", detail: "Full AMD SEV-SNP / Intel TDX / AWS Nitro cert-chain, pinned vendor root, TCB SVN & reportData binding." },
    { id: "M02", name: "M2: Verified Core Extraction (Lean 4 ↔ Rust ↔ TS)", pillar: "wave-1-tcb", command: "shipwright moonshots demo --wave 1 --json", detail: "Generates Lean 4 + Rust no_std predicates with Z3 equivalence miter proving zero translation drift." },
    { id: "M03", name: "M3: Goldilocks STARK/FRI Execution Trace Prover", pillar: "wave-1-tcb", command: "shipwright moonshots demo --wave 1 --json", detail: "64-bit Goldilocks prime field AIR + Merkle-committed trace + Fiat-Shamir FRI query openings." },
    { id: "M04", name: "M4: Linux eBPF LSM Runtime Policy Compiler", pillar: "wave-1-tcb", command: "shipwright moonshots demo --wave 1 --json", detail: "Compiles execve/openat/socket_connect policies to BPF + Z3 soundness proof blocking IMDS & traversal." },
    { id: "M05", name: "M5: C2SP Multi-Witness Transparency Quorum", pillar: "wave-1-tcb", command: "shipwright moonshots demo --wave 1 --json", detail: "M-of-N C2SP tlog-checkpoint note verification with duplicate-key rejection & split-view equivocation detection." },
    { id: "M06", name: "M6: Cross-Repo Atomic Release Trains", pillar: "wave-2-formal", command: "shipwright moonshots demo --wave 2 --json", detail: "Multi-repo DAG waves, wire-schema compatibility checks, Z3 version prover & reverse-order atomic rollback." },
    { id: "M07", name: "M7: Production Traffic Shadowing & Equiv Prover", pillar: "wave-2-formal", command: "shipwright moonshots demo --wave 2 --json", detail: "In a run: compound_quality `shadow` (ADR-0088). Status/body parity, p99 latency budget, SQL seq_scan regression gate & Z3 observational equivalence." },
    { id: "M08", name: "M8: 24/7 Concolic Bug-Hunting Engine", pillar: "wave-2-formal", command: "shipwright moonshots demo --wave 2 --json", detail: "Z3 branch-negation concolic exploration with concrete PoC model extraction & no-issue-without-PoC gate." },
    { id: "M09", name: "M9: Closed-Loop Self-Healing Production SRE", pillar: "wave-2-formal", command: "shipwright moonshots demo --wave 2 --json", detail: "Multi-window SLO burn detector, counterfactual commit bisect & ADR-0047 human-approval canary gating." },
    { id: "M10", name: "M10: Concurrency & Distributed-Lock Model Checker", pillar: "wave-2-formal", command: "shipwright moonshots demo --wave 2 --json", detail: "In a run: compound_quality `locks` (ADR-0088). Explicit-state BFS AB-BA deadlock & mutex explorer with shortest counterexample trace + Z3 invariant." },
    { id: "M11", name: "M11: Spec-First BOED Ambiguity-to-Proof", pillar: "wave-3-factory", command: "shipwright moonshots demo --wave 3 --json", detail: "Ranks high-risk spec ambiguities by Shannon entropy gain (BOED) and locks resolved specs before coding." },
    { id: "M12", name: "M12: Online Constrained-Bandit Model Router", pillar: "wave-3-factory", command: "shipwright moonshots demo --wave 3 --json", detail: "Cost-per-surviving-merge router subject to a hard UCB ceiling on defect escape rate." },
    { id: "M13", name: "M13: Live Causal Codebase World Model", pillar: "wave-3-factory", command: "shipwright moonshots demo --wave 3 --json", detail: "Incremental module/DB/SLO/taint-sink graph computing transitive blast radius & top-K surgical context." },
    { id: "M14", name: "M14: Cross-Org Federated Macaroon A2A Mesh", pillar: "wave-3-factory", command: "shipwright moonshots demo --wave 3 --json", detail: "RFC 2104 HMAC-SHA256 chained attenuated capability tokens for zero-trust cross-org A2A handoffs." },
    { id: "M15", name: "M15: Autonomous Large-Scale Migration Compiler", pillar: "wave-3-factory", command: "shipwright moonshots demo --wave 3 --json", detail: "Decomposes migrations into bisectable size-bounded PR waves with API preservation & expand-contract safety." },
    { id: "M16", name: "M16: HW/Firmware & Smart-Contract Pack", pillar: "wave-4-vertical", command: "shipwright moonshots demo --wave 4 --json", detail: "In every run whose change touches such code (ADR-0088). Solidity CEI reentrancy, Verilog blocking-assignment race & Rust no_std firmware auditor + Z3 conservation invariant." },
    { id: "M17", name: "M17: Verified Financial & Billing Ledger Pack", pillar: "wave-4-vertical", command: "shipwright moonshots demo --wave 4 --json", detail: "In a run: compound_quality `ledger` (ADR-0088). Z3 double-entry conservation of funds, idempotent retry checks & PCI/SOX segregation-of-duties." },
    { id: "M18", name: "M18: AI/LLM Application Verification Pack", pillar: "wave-4-vertical", command: "shipwright moonshots demo --wave 4 --json", detail: "In a run: compound_quality `ai_app` (ADR-0088). Dataset PII-IFC lineage gate, red-team resistance floor, eval regression & cost/latency ceilings." },
    { id: "M19", name: "M19: M4 Air-Gapped Sovereign Mode", pillar: "wave-4-vertical", command: "shipwright moonshots demo --wave 4 --json", detail: "Zero-egress enforcement, SHA-256 offline toolchain mirrors, HSM sealing & sneakernet proof bundles." },
    { id: "M20", name: "M20: Live Cryptographic Trust & Compliance Feed", pillar: "wave-4-vertical", command: "shipwright moonshots demo --wave 4 --json", detail: "Tamper-evident live Trust Feed combining C2SP root, STARK root, DORA & SOC2/ISO-27001/FedRAMP controls." },
  ],
};
