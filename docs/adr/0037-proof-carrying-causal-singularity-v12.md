# 0037. Shipwright v12.0: The Proof-Carrying, Non-Interferent, Causal Engineering Singularity

Status: accepted · Date: 2026-12-21

## Context

With `v11.1.0`, Shipwright completed **100/100** legacy bash command retirement (`0` remaining legacy bash command LOC, `156` pure TypeScript CLI commands across 11 DDD contexts) and shipped verifier soundness auditing, workflow crystallization, skill-rot detection, symbolic path exploration, and shared-blackboard teams (`ADR-0036`).

Late-2026 computer science, programming-languages, formal-methods, and distributed-systems research exposes six deeper structural frontiers that no code-first agent harness has yet unified:

1. **Multi-Logic Verification IR (`VIR`) & Contrapuntal Validation** (`arXiv:2611.02285`, `arXiv:2608.07625`, `arXiv:2610.30059`): maintaining proofs separately from code creates a net tax, and autoformalization can prove the wrong English intent.
2. **Specification Satisficing** (`arXiv:2611.16289`): agents overfit literal examples and omit implicit engineering obligations (idempotency, rollback, concurrency fencing, boundary guards).
3. **Purpose-Compiled Information-Flow Non-Interference** (`arXiv:2610.16414`, ICSE 2026) & **Pre-Flight Assurance Envelopes** (`arXiv:2609.16302`): syntactic prompt filters cannot provide mathematical non-interference, and risk bounds must be computed *before* burning tokens and tightened monotonically mid-run.
4. **Structural Causal Production Intelligence** (`arXiv:2605.18327`): raw OTLP telemetry wastes ~60% of tokens chasing cascading symptoms instead of isolating root-cause commits/modules.
5. **Symbol-Addressed Semantic AST-CRDT Workspaces** (`arXiv:2608.23740`): parallel agents working in isolated text diffs suffer silent 5–10% semantic contract conflicts at merge time.
6. **Algebraic Effect-Typed Capability Kernel, Anti-Homogenization Topology & Kernel-Locked Ouroboros Evolution** (`arXiv:2609.13890`, `arXiv:2610.09824`, `arXiv:2611.38501`): capabilities should be statically declared and offline-replayable, parallel attempts must resist homogenization, and self-improvement must never touch the safety/verifier kernel.

## Decision

Shipwright v12.0 adds six modular, F1–F12-compliant pillars:

1. **Pillar 1 — `VIR-1` & Specification Satisficing (`src/contexts/planning/domain/verification-ir.ts`, `spec-satisficing.ts`):** Compile requirements once into `VirDocument` and lower simultaneously to Z3 `QF_LIA` SMT-LIB2 (live-verified), Lean 4 structures/theorems, TypeScript runtime guards, and Contrapuntal accept/reject boundary tables (`shipwright spec vir`), paired with fail-closed satisficing/overfitting detection (`shipwright spec challenge`).
2. **Pillar 2 — Purpose-Compiled IFC & Pre-Flight Assurance Envelopes (`src/contexts/governance/domain/purpose-ifc.ts`, `assurance-envelope.ts`):** 4-level integrity lattice (`untrusted < derived < verifier_endorsed < trusted`) and pre-flight autonomy ceilings (`AUTO_MERGE → DENY`) with monotonic mid-run shrinking, both proved sound via live Z3 `unsat` theorems (`shipwright guard ifc`, `shipwright guard envelope`).
3. **Pillar 3 — Causely OTLP↔AST Causal Engine & Semantic AST-CRDT Workspace (`src/contexts/observability/domain/causal-graph.ts`, `src/contexts/delivery/domain/semantic-crdt.ts`):** Counterfactual `do(node)` root-cause isolation (`shipwright sre causal`) and vector-clock AST-symbol merge with live `ContractDelta` notifications (`shipwright merge-train crdt`).
4. **Pillar 4 — Algebraic Effect Kernel, Offline Replay, Anti-Homogenization Topology & Ouroboros (`src/shared/kernel/effect-kernel.ts`, `src/contexts/orchestration/domain/topology-selector.ts`, `src/contexts/learning/domain/ouroboros-evolver.ts`):** Compile-time typed capabilities with 100% offline zero-LLM deterministic replay (`shipwright replay effect`), minimum-cost topology routing + Jaccard clone re-seeding (`shipwright route topology`), and bounded self-evolution cryptographically locked out of `IMMUTABLE_KERNEL_PREFIXES` (`shipwright evolve-harness ouroboros`).
5. **Pillar 5 — Dead Legacy Bash Library Purge:** Deleted 17 unreachable legacy `scripts/lib/*.sh` helpers and orphaned tests (`-6,172` LOC) and tightened `arch-baseline.json` + `bash-probe-baseline.json`.
6. **Pillar 6 — Proof & Causal Glass Control Plane API (`dashboard/services/v12-singularity.ts`, `GET /api/frontier/v12`):** Exposes live telemetry across all eight v12.0 singularity engines.

## Consequences

- Every safety/formal theorem (VIR consistency/unsat-core, IFC non-interference, Assurance Envelope soundness) is machine-verified live against `z3 -in` in CI (`src/adapters/quality/v12-live-proofs.test.ts`).
- `dashboard/` remains strictly isolated from `src/` (F3/F12), every new module obeys F1/F2/F7 (`≤ 300` LOC/file, `≤ 40` LOC/fn), and Biome + ast-grep stay at `0/0`.
