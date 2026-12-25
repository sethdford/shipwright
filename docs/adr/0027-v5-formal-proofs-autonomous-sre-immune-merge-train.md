# 0027. Shipwright v5.0: Neuro-Symbolic Proofs, Autonomous SRE, AI Lead, Immune System & Speculative Merge Train

Status: accepted · Date: 2026-12-19
Corrected by: [ADR-0076](0076-a-control-acts-on-the-run-or-says-that-it-cannot.md): nothing is rolled back or mitigated by itself

## Context

Shipwright v4.x established cryptographically signed SLSA/in-toto `ProofReceipt` attestations,
multi-model routing, MicroVM sandboxes, live OTLP canary rollback, and deterministic simulation
testing (ADRs 0021–0026). Pushing past the 2026–2027 autonomous software factory frontier requires
five additional closed-loop capabilities:

1. Mathematical formal verification of safety invariants (`Z3` SMT proofs with counterexample
   witnesses) rather than relying solely on sampled tests.
2. Universal production triggers (OTLP SLO breach, PagerDuty, CI, CVE, webhooks) that take
   reversible fenced mitigation first and synthesize a failing holdout reproducer automatically.
3. AI-led goal decomposition into codebase-grounded executable spec DAGs with explicit HITL
   spec-approval gates and bidirectional spec-code drift enforcement in CI.
4. Continuous architectural anti-entropy that compiles prose rules and recurring failures into
   tested `ast-grep` rules and schedules `diff-verify`-gated refactoring plans.
5. Speculative multi-agent merge queues that catch cross-PR semantic conflicts, anti-gaming
   history-scrubbed agent worktrees, and Merkle-hashed agent tool-call provenance.

## Decision

Shipwright v5.0 adds five `ts-native` control-plane commands and corresponding dashboard views,
all honoring F1–F12 fitness rules:

- **Wave E1 (`shipwright prove`):** Pure SMT-LIB2 obligation compiler and Z3 verdict/counterexample
  parser in `src/contexts/quality/domain/formal-prover.ts`. Proves built-in `durability-fencing`,
  `budget-cap`, and `trust-tier` theorems plus `@smt-invariant` / `.smt2` obligations, returning
  exit `2` with concrete counterexample witnesses on `sat`, and extending `ProofReceipt.formalProof`.
- **Wave E2 (`shipwright sre` + `/api/sre/trigger`):** Universal trigger normalizer, reversible
  fenced mitigation planner with deterministic `IdempotencyKey`, git-churn + stack-trace root-cause
  localizer, and `bun:test` holdout reproducer synthesizer in
  `src/contexts/orchestration/domain/sre-incident.ts` and `dashboard/services/sre-triggers.ts`.
- **Wave E3 (`shipwright lead` / `shipwright spec-sync`):** Codebase-grounded `ExecutableSpecDag`
  planner with HITL checkpoints and CI-enforced bidirectional spec-code drift detection (`exit 2`
  on out-of-scope edits or unapproved HITL gates) in `src/contexts/planning/domain/ai-lead.ts`.
- **Wave E4 (`shipwright immune`):** Prose-to-`ast-grep` rule compiler (emitting both rule YAML and
  valid/invalid test YAML) plus live repository Architectural Entropy scorer and refactor queue in
  `src/contexts/governance/domain/immune-system.ts`.
- **Wave E5 (`shipwright merge-train` + Anti-Gaming + Merkle Provenance):** Graph-colored
  speculative parallel merge queue catching file overlaps, shared symbol contracts, and context
  coupling; verifiable Merkle inclusion proofs over agent tool-call transcripts
  (`ProofReceipt.transcriptMerkle`) in `src/contexts/delivery/domain/merge-train.ts`; and hermetic
  worktree history scrubbing in `src/adapters/agent/antigaming-worktree.ts`.
- **Wave E6 (Dashboard v5 Autonomy Command):** `GET /api/frontier/autonomy-v5` and live Level 1–5
  Autonomy Scorecard panel in `dashboard/src/views/frontier-hitl.ts`.

## Consequences

- Safety properties (lease fencing, budget caps, trust tiers) are now backed by real Z3 `unsat`
  proofs rather than only example-based tests.
- Production incidents, high-level goals, architectural drift, and concurrent agent PRs now form
  a single closed-loop AI-led delivery and governance system.
- Operators gain an executive Level 1–5 Factory Maturity scorecard in the Dashboard alongside live
  HITL and SRE containment controls.
