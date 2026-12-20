# 0033. Shipwright v8.0: Beyond-Late-2026-Frontier Autonomous Factory

Status: accepted · Date: 2026-12-20

## Context

By late 2026, six structural bottlenecks separate proof-carrying software factories from
post-frontier autonomous engineering:

1. **Unfaithful specifications (`Verus-SpecGym`, arXiv:2605.26457):** A spec can be Z3-consistent
   yet miss or invert human intent.
2. **Assumed sandbox containment (`PASAC` / `BAS`, arXiv:2610.12463):** Real 2026 agent incidents
   failed when "no internet" was assumed instead of measured, or stalled runs looped into boundary
   probes without safe-exit abstention.
3. **Expensive trajectory-level search (`SWE-Verifier`, arXiv:2610.30284):** Best-of-N rollouts
   cost `~4.19×` tokens even though `< 5%` of steps determine outcome quality.
4. **Under-specified issues & mid-run drift (`SGVR`, arXiv:2612.26814):** Coding before resolving
   high-entropy ambiguity wastes entire build cycles, and plans without executable sub-goals drift.
5. **Single-PR blind spots (`SWE-EVO`, arXiv:2512.18470 / `SWE Refactor Bench`, arXiv:2608.23564):**
   Real releases span interdependent PRs with shared ABI contracts and stacked rollback dependencies.
6. **Static failure memories & classical-only receipts (`Socratic-SWE`, arXiv:2606.07412 + Dec 2026
   Joint PQC Roadmap):** Repeated CEGAR/PCC mistakes must compile into executable micro-regressions,
   and long-lived audit receipts need quantum-resistant hash-based signatures alongside Ed25519.

## Decision

Shipwright v8.0 adds six pure F1 domain engines with F2 CLI / dashboard integration:

1. **4-Bucket Executable Spec Faithfulness Gate** (`src/contexts/planning/domain/spec-faithfulness.ts`,
   `shipwright spec faithfulness`) — classifies executable probes across `sound_complete`,
   `sound_incomplete`, `unsound_complete`, and `unsound_incomplete`.
2. **5-Layer Proactive Boundary Assurance Stack** (`src/contexts/governance/domain/boundary-assurance.ts`,
   `shipwright boundary <verify|safe-exit|scope-check>`) — enforces measured containment, signed
   scope contracts, mandatory safe-exit abstention, and cross-run covert-channel detection.
3. **Selective Step-Level Action Verifier** (`src/contexts/delivery/domain/selective-verifier.ts`) —
   triggers micro-branching only on `< 5%` high-leverage steps (`~1.08×` vs `4.19×` Best-of-N) with
   a two-stage rubric selector and hard test/boundary vetoes.
4. **SGVR Sub-Goal Milestones & Active Ambiguity Entropy Gate**
   (`src/contexts/planning/domain/sgvr-clarity.ts`, `shipwright spec clarity|milestones`) — gates
   high-entropy issues with 1–3 ranked clarifying questions and binds `plan.md` to executable checks.
5. **Third-Generation Multi-PR Release Evolution Campaign Engine**
   (`src/contexts/delivery/domain/campaign.ts`, `shipwright campaign <plan|verify|rollback>`) —
   plans conflict-free disjoint-path topological waves, verifies inter-PR ABI contracts fail-closed,
   and computes stacked rollback/rebase plans.
6. **Socratic Trace Rule Compiler + Hybrid Post-Quantum Receipts**
   (`src/contexts/learning/domain/socratic-trace-compiler.ts`,
   `src/contexts/delivery/domain/pq-attestation.ts`, `GET /api/frontier/v8`) — compiles recurring
   failure traces into ranked behavioral rules + micro-regression assertions and signs receipts with
   `hybrid_pq_v1` (`Ed25519` + 67-chain pure F1 FIPS 180-4 `WOTS-SHA256-w16`).

## Consequences

- Every engine respects strict Clean Architecture / DDD fitness rules (`F1–F12`), zero external
  native dependencies in pure F1 domain modules, and full `bun run check` CI enforcement.
- Operators gain live telemetry at `GET /api/frontier/v8` and 50 `ts-native` CLI commands
  (`100/100` bash commands ported).
