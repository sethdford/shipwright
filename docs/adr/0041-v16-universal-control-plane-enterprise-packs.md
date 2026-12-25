# ADR-0041: Shipwright v16.0 — Universal Formally Verified Autonomous Control Plane (6 Enterprise Domain Packs)

Status: accepted, partly superseded by [ADR-0068](0068-packs-check-plans-and-carry-none-out.md)
Date: 2026-12-22
Release: v16.0.0
Extends: [ADR-0005](0005-durability-contract-and-deployment-modes.md), [ADR-0008](0008-fitness-functions-everywhere.md), [ADR-0039](0039-v14-lean4-and-machine-level-tcb.md), [ADR-0040](0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)

> Changed by ADR-0068: The writers for clusters, data and databases were never used by a command and are gone.

## Context

Through v15.0, Shipwright established a 100% Zero-Bash TypeScript-on-Bun autonomous engineering control plane backed by Lean 4.37.1 (`--trust=0`), four zero-crate Rust TCB binaries (`dual-kernel-rs`, `binary-verifier-rs`, `sandbox-rs`, `tcb-kernel-rs`), Z3 `QF_LIA`/`QF_BV` + LRAT proofs, durability-fenced (`FenceToken` + `IdempotencyKey`) side effects, and 67-chain post-quantum `WOTS-SHA256-w16` signed receipts.

Modern enterprises face identical formal-safety, fencing, and auditability failures outside source-code PRs: unbounded AIOps remediations, silent PII leaks in analytics pipelines, insecure Terraform/Kubernetes manifests and over-provisioned cloud spend, unverified binary releases, lock-blocking database migrations, and unverified ML model rollouts or manual compliance evidence collection.

## Decision

Generalize Shipwright's formally verified, F10-fenced, post-quantum attested control plane into **six first-class Enterprise Domain Packs** shipped natively inside our Clean Architecture / DDD contexts:

1. **Pack 1 — Autonomous Operations & AIOps (`shipwright ops`, `orchestration` + `integrations`):**
   - Pure F1 remediation planner (`src/contexts/orchestration/domain/ops-remediation.ts`) with automatic inverse rollbacks and Z3 `QF_LIA` blast-radius/quorum/traffic/cost proofs.
   - F10-enforced `OpsWriter` port (`src/contexts/integrations/ops-writer-port.ts`) and `FencedOpsWriter` adapter (`src/adapters/integrations/fenced-ops-writer.ts`) routing every cluster mutation through `SideEffects.begin`/`finish`.
2. **Pack 2 — Verified Data & Analytics Pipelines (`shipwright data`, `quality` + `integrations`):**
   - Pure F1 schema-evolution compatibility checks, column-level `PUBLIC < INTERNAL < PII < PCI` IFC Z3 `QF_LIA` non-interference proofs with approved `hash_sha256` declassifiers, and financial/null-rate/Shadow-Twin drift proofs (`src/contexts/quality/domain/data-pipeline-verifier.ts`).
   - F10-enforced `DataWriter` port (`src/contexts/integrations/data-writer-port.ts`) and cost-capped `FencedDataWriter` adapter (`src/adapters/integrations/fenced-data-writer.ts`).
3. **Pack 3 — IaC Policy Verifier & Cloud FinOps (`shipwright iac`, `governance`):**
   - Pure F1 Terraform + Kubernetes security policy analyzer & Z3 `QF_LIA` prover (`src/contexts/governance/domain/iac-policy-verifier.ts`) blocking wildcard IAM, public S3 buckets, exposed DB ports, and privileged containers while proving Cloud FinOps right-sizing preserves p99 CPU/memory headroom and lowers monthly spend.
4. **Pack 4 — Zero-Trust Supply-Chain & Binary Release (`shipwright supply-chain`, `quality`):**
   - Pure F1 CycloneDX SBOM/lockfile integrity & reachable CVE gate + 67-chain `WOTS-SHA256-w16` release attestation (`src/contexts/quality/domain/supply-chain-release.ts`), wired live to `native/binary-verifier-rs --audit` (ELF64 PIE/RELRO/NX/W^X + Merkle root) and `native/sandbox-rs --hermetic --self-test`.
5. **Pack 5 — Zero-Downtime Database & Schema Migrations (`shipwright migrate`, `delivery` + `integrations`):**
   - Pure F1 expand-contract DDL lock-safety verifier & Z3 `QF_LIA` prover (`src/contexts/delivery/domain/migration-verifier.ts`), live dual-version (N-1 / N+1) SQLite query verification, and F10-enforced `MigrationWriter` / `FencedMigrationWriter`.
6. **Pack 6 — AI/ML Model Ops Release Gate & Regulated Compliance (`shipwright comply`, `governance`):**
   - Pure F1 ML/LLM Honesty Lock release gate (zero silent arm drops, zero holdout contamination, exact paired sign-test superiority, latency/cost caps), Z3 `QF_LIA` financial double-entry conservation-of-value prover, and 67-chain `WOTS-SHA256-w16` signed SOC 2 (`CC6.1`/`CC8.1`), ISO 27001 (`A.8.25`), and HIPAA (`§164.312(b)`) Compliance Evidence Bundles (`src/contexts/governance/domain/mlops-compliance.ts`, `compliance-wots.ts`).

### Unified Control Plane Integration

- All 6 commands are registered as `ts-native` in `docs/plans/port/progress.json`, routed via `scripts/sw`, exposed via `shipwright capabilities --json`, and served as 6 additional governed MCP tools (27 total) under the TAP Reference Monitor.
- `shipwright demo` executes all **34 live non-mocked stages** (including stages 29–34 across all 6 enterprise packs).
- Control Plane Studio exposes `GET /api/frontier/v16` (`dashboard/services/v16-enterprise-packs.ts`) and renders live telemetry counters (`~/.shipwright/v16-telemetry.json`) at the top of Safety → Proof & Quality (`dashboard/src/views/frontier-v15.ts`).

## Consequences

- Every mutation across Operations, Data Pipelines, and Database Migrations inherits Shipwright's statically enforced F10 `(FenceToken, IdempotencyKey)` durability contract (`tools/arch/f10-fence-check.ts`).
- Every domain pack fails closed on live Z3 counterexamples (`COUNTEREXAMPLE_SAT`), stale lease fences, or tampered `WOTS-SHA256-w16` receipts — proven continuously in `src/adapters/quality/v16-live-proofs.test.ts` and `bun run pack:verify`.
