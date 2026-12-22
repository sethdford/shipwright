# ADR-0042: Shipwright v17.0 — Distributed Temporal Proofs, Zero-Knowledge Compliance, Continuous Runtime Attestation & Federated Proof Mesh

Status: accepted
Date: 2026-12-22
Release: v17.0.0
Extends: [ADR-0040](0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md), [ADR-0041](0041-v16-universal-control-plane-enterprise-packs.md)

## Context

Shipwright `v16.1` verifies single-step properties across 6 Enterprise Domain Packs (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`) inside a single repository. Six structural boundaries remained:

1. **Multi-step distributed interleavings:** single-step Z3 checks cannot catch multi-step split-brain races or saga compensation bugs.
2. **Confidential external auditing:** signed WOTS bundles still expose plaintext claims/digests to third parties.
3. **Post-deploy runtime drift:** proofs stopped at deploy time rather than continuously checking live binaries/configs and triggering fenced rollbacks.
4. **Live enterprise system formats:** production teams emit `terraform show -json`, `kubectl get -o json`, `Cargo.lock`/`package-lock.json`/`bun.lock` CycloneDX 1.6 SBOMs, and Alertmanager/PagerDuty v3 webhooks.
5. **Cross-service wire breakage:** API/Protobuf contract regressions across microservices were not formally checked for Liskov substitutability.
6. **Multi-repo / cross-org trust:** single-repo proofs did not chain transitively across a fleet or bind into Agent-to-Agent (A2A v1.0) task handoffs.

## Decision

Introduce six DDD-aligned Frontier Pillars in **Shipwright v17.0.0**:

1. **Pillar 1 — Bounded Temporal & Distributed Protocol Prover (`shipwright protocol`, `quality`):** pure F1 `k`-step Z3 `QF_LIA` Bounded Model Checker (`protocol-bmc.ts`) with frame axioms, concrete counterexample trace extraction, Shipwright's own F10 lease/fence model (`SHIPWRIGHT_FENCED_LEASE_PROTOCOL`), split-brain mutant, and distributed saga model.
2. **Pillar 2 — Zero-Knowledge Selective-Disclosure Audit Proofs (`shipwright zk`, `governance`):** pure F1 salted SHA-256 Merkle commitment tree + Fiat-Shamir transcript challenge + 67-chain `WOTS-SHA256-w16` root signature (`zk-disclosure.ts`) proving compliance offline with zero confidential secret leakage.
3. **Pillar 3 — Live Runtime Attestation & Drift-to-Rollback (`shipwright runtime`, `orchestration`):** zero-crate Rust TCB binary #5 (`native/runtime-guard-rs`) computing live binary/config SHA-256 & Linux posture + Z3 `QF_LIA` rollback quorum proof + F10-fenced quarantine.
4. **Pillar 4 — Real Enterprise Connectors:** `iac-plan-json.ts` (`terraform show -json` & `kubectl get -o json`), `lockfile-sbom.ts` (`Cargo.lock`, `package-lock.json`, `bun.lock` -> CycloneDX 1.6 + OSV matcher), and `alert-webhooks.ts` (Alertmanager & PagerDuty v3).
5. **Pillar 5 — Formal API / Wire-Protocol & Liskov Prover (`shipwright contract`, `quality`):** OpenAPI, JSON Schema & Protobuf (`.proto`) parser + Z3 `QF_LIA` precondition-weakening / postcondition-strengthening subtyping prover (`contract-prover.ts`).
6. **Pillar 6 — Federated Multi-Repo Proof Mesh & Proof-Carrying A2A (`shipwright mesh`, `integrations`):** Merkle-chained, WOTS-signed Fleet Proof Registry + transitive dependency verifier + signed Proof-Carrying A2A v1.0 handoffs (`federated-mesh.ts`).

## Consequences

- **32 governed MCP tools** under the TAP Reference Monitor, **39-stage** zero-API-key `shipwright demo`, and Control Plane Studio `GET /api/frontier/v17`.
- Five zero-crate Rust TCB binaries (`dual-kernel-rs`, `binary-verifier-rs`, `sandbox-rs`, `tcb-kernel-rs`, `runtime-guard-rs`), all built with Linux Full RELRO + PIE.
- Zero new F1–F12 violations; all domain modules remain pure F1 with offline fail-closed verification.
