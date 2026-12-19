# ADR-0031: Shipwright v7.0 — Zero-Human-Code-Review, Proof-Carrying Autonomous Software Factory

- **Status:** Accepted
- **Date:** 2026-12-19
- **Context:** Planning, Quality, Governance, Delivery, Platform, Dashboard

## Context

Even with formal kernel theorems (ADR-0027), MGM scaffold evolution (ADR-0029), and 10-CVE PatchGuard + BFT-SpecGuard (ADR-0030), human code review remained the primary bottleneck in autonomous engineering because five structural failure modes still required human inspection of diffs:

1. **Ambiguous or contradictory intent** before code is written.
2. **Agent satisficing** (Purdue `arXiv:2611.16289`): agents silently dropping edge-case requirements, skipping tests, or writing tautological assertions.
3. **Unscoped review policy**: treating safe pure-implementation changes identically to specification or security-boundary changes.
4. **Hidden runtime regressions** outside unit test suites.
5. **Large, unaudited merge gates**: verification pipelines too large to trust without a small, mathematically verified Trusted Computing Base (TCB).

## Decision

Shipwright v7.0 introduces a 6-pillar **Proof-Carrying Change (PCC)** architecture that replaces line-by-line human code review with mechanical verification and review-by-exception:

1. **Pillar 1 — Intent-to-Formal-Spec Z3 Compiler (`shipwright spec`):**
   - Pure F1 domain (`src/contexts/planning/domain/spec-compiler.ts`) parses Markdown requirements into atomic `REQ-NNN` invariants, compiles QF_LIA SMT-LIB2 with `:produce-unsat-cores true`, surfaces missing security/SLO boundary questions, and runs live `z3 -in` to prove satisfiability or emit the minimal contradicting `REQ-NNN` unsat core (`exit 2`).
2. **Pillar 2 — SatisFix 100% Requirement Traceability Gate (`shipwright satisfix`):**
   - Pure F1 domain (`src/contexts/quality/domain/satisfix.ts`) verifies that 100% of `REQ-NNN` atoms bind to passing verification artifacts (`unit_test`, `property_test`, `z3_theorem`, `shadow_replay`, `e2e`) and scans diffs for satisficing signals (skipped tests, tautological assertions, TODO/stubs, deferred throws, lint suppressions).
3. **Pillar 3 — Spec-First Review-by-Exception Policy (`shipwright exception`):**
   - Pure F1 domain (`src/contexts/governance/domain/review-by-exception.ts`) classifies diffs into `implementation`, `specification`, `verification_kernel`, and `irreversible_side_effect`. Pure implementation diffs qualify for `zero_human_review`; humans review only intent specs, the verification kernel, and irreversible boundaries.
4. **Pillar 4 — Differential Production-Traffic Shadow Twin & Invariant Miner (`shipwright shadow`):**
   - Pure F1 domain (`src/contexts/delivery/domain/shadow-replay.ts`) + F5 HTTP adapter (`src/adapters/delivery/fetch-shadow-http.ts`) mines endpoint status, JSON key schema, and p99 latency invariants from recorded traffic and diffs candidate vs. baseline responses, blocking any unintended drift outside declared `--allow-path` prefixes.
5. **Pillar 5 — Self-Verified `< 250`-LOC Proof-Carrying Merge Kernel (`shipwright pcc`) + Z3 `PCC-001`:**
   - Zero-dependency, `< 250`-LOC TCB kernel (`src/contexts/quality/domain/pcc-kernel.ts`) verifies all 8 independent proof gates (`G1_FORMAL_SPEC` through `G8_SIGNED_RECEIPT`).
   - Verified by a 6th live Z3 theorem (`PCC-001: pcc-kernel-no-bypass` in `formal-prover-obligations.ts`), mathematically proving `ALLOW_ZERO_HUMAN_MERGE` is unsatisfiable if any gate fails.
6. **Pillar 6 — Progressive Canary Rollout & Auto-Invariant Compiler (`shipwright canary`) + `GET /api/frontier/v7`:**
   - Pure F1 state machine (`src/contexts/delivery/domain/progressive-canary.ts`) advances verified changes `1% → 10% → 50% → 100%`. Any error-rate or p99 latency SLO breach immediately rolls back to `0%` and emits a permanent `@smt-invariant` + regression holdout directive.
   - Exposed via `GET /api/frontier/v7` (`dashboard/services/v7-zero-review.ts`) and proved live in 10 zero-API-key stages via `shipwright demo`.

## Consequences

- Human engineering effort shifts from reviewing generated implementation diffs to authoring/reviewing formal specs, auditing the `< 250`-LOC PCC kernel, and approving irreversible side-effect boundaries.
- All 6 pillars obey F1–F12 strict clean architecture (`0` Biome warnings, `0` dependency-cruiser cycles, `0` ad-hoc I/O in `src/contexts/`).
