# 0038. Shipwright v13.0: AI-Research v39.1.0 Verified Autonomy Integration

Status: accepted · Date: 2026-12-21

## Context

With `v12.1.0`, Shipwright completed live fail-closed pre-PR verification, tournament anti-homogenization, real Ouroboros SHA-256 kernel locking, and 100% Zero-Bash command retirement (`ADR-0037`). Auditing `sethdford/ai-research` `v39.1.0` surfaced six deeper, mathematically verified mechanisms that close residual trust gaps in autonomous software factories:

1. **Honesty & Live Gate Mutation (`honesty-kit`)**: Pre-execution specs can quietly drift in the same commit as the implementation, evaluation arms can be silently dropped from reports, and gates that pass unit tests can still be inert in production.
2. **Statement Non-Triviality & Unseen-Session Claim Gate (`verified-claims-pipeline`)**: A green proof of a vacuous (`P` unsat) or trivial (`P ∧ ¬G` unsat) spec proves nothing, and independent red-teaming uncovered 8 meta-level bypasses (`B1–B8`: self-granted `sorryAx`/`trustCompiler`, bare exclusion lists, source-dir redirection, lock shrink, silent re-lock, missing-tool fail-open, challenge substitution, module-glob redirection).
3. **Independent Zero-Shared-Code Rust Dual-Kernel & Checkable LRAT UNSAT Proofs (`dual-kernel-rs`, `lean4export-fidelity-audit`, `TrieLRAT`)**: Relying solely on a single-language verifier or trusting solver stdout strings leaves a shared-mode failure risk.
4. **De Bruijn Pre-Order AST Canonicalization & Dynamic `invariant_probes` (`agent-research-oversight`)**: Line-based diff checks suffer false positives on variable renames and helper extractions and miss preexisting no-diff defects.
5. **Deterministic Counterexample Witness Synthesis (`autospec-fix`)**: Failed formal gates should feed exact counterexample witnesses and minimal repair patches directly into CEGAR rather than prose error strings.
6. **Exact Wasserstein-1 DRO TailCVaR & Z3 Continuous Drift Certification (`dro-portfolio-lean`, Mathlib Remark 6.6 & `RU.lean`)**: Point estimates and empirical means understate tail cost and latency shocks under distribution shift.

## Decision

Shipwright v13.0 integrates all six mechanisms across our clean DDD contexts (all F1–F12 compliant):

1. **Pillar 1 — Pre-Execution Spec Lock & Live Gate Mutation Harness (`src/contexts/governance/domain/spec-lock-honesty.ts`, `src/contexts/delivery/application/live-gate-mutator.ts`):** `shipwright guard lock` enforces L1/L5/L6 SHA-256 + git-commit ordering locks, 100% `prereg-arms` vs `results-verdicts` accountability, and 5-question `CORRECTIONS` ledgers; `shipwright eval mutate-gates` injects 10 live red-team mutations + 2 clean controls directly into production gates proving 100% kill rate and 0% FPR.
2. **Pillar 2 — Live Z3 `#probe` & `B1–B8` Claim Gate (`src/contexts/planning/domain/statement-probe.ts`, `claim-gate-b1-b8.ts`):** `shipwright spec probe` runs 3 live Z3 `QF_LIA` queries classifying `NON_TRIVIAL`, `VACUOUS`, `TRIVIAL`, `REFUTED`, or fail-closed `NOT_RUN` (`B6`), paired with all 8 `B1–B8` unseen-session bypass defenses.
3. **Pillar 3 — Standalone Rust Dual-Kernel Verifier & Independent LRAT Checker (`native/dual-kernel-rs/`, `src/contexts/quality/domain/dual-kernel-lrat.ts`):** Offline-compiled zero-crate (`std`-only) Rust verifier (FIPS 180-4 SHA-256 + `27/27` self-test with 0 FP/FN) plus independent Reverse Unit Propagation (RUP) LRAT UNSAT certificate verifier and `lean4export` v3.0 auditor (`shipwright prove dual-kernel`).
4. **Pillar 4 — Zero-Dep De Bruijn AST Alpha-Canonicalizer & Dynamic `invariant_probes` (`src/contexts/delivery/domain/debruijn-ast.ts`, `invariant-probes.ts`):** Pre-order De Bruijn lexical indexing with pure local helper-extraction beta-reduction (`60`-case multi-domain adversarial fuzzer: `0/30` FPR, `30/30` TPR) plus full-module baseline semantic probes (`shipwright eval probes`).
5. **Pillar 5 — AutoSpec-Fix Witness Synthesis & CEGAR Integration (`src/contexts/planning/domain/autospec-fix.ts`, `src/contexts/delivery/domain/cegar-feedback.ts`):** Deterministically converts failed `#probe`, satisficing, `B1–B8`, and VIR boundary checks into concrete failing `WitnessCase` inputs, `ContractRepairPatch` edits, and `### AutoSpec-Fix Counterexample Witnesses` CEGAR directives (`shipwright spec repair`).
6. **Pillar 6 — Exact Wasserstein-1 DRO TailCVaR & Z3 `QF_LRA` Drift Certification (`src/contexts/delivery/domain/dro-tailcvar.ts`, `shipwright canary dro`):** Implements Rockafellar–Uryasev empirical $\text{CVaR}_\alpha^{\hat{P}_N}(L)$ plus Remark 6.6 $+\varepsilon/\alpha$ guarding BATS budgets (`evaluateDroBatsBudget`) and progressive canary SLO rollbacks (`evaluateDroCanarySlo`), certified under continuous $\pm\delta$ drift via live Z3 `QF_LRA`.
7. **Control Plane Scorecard (`dashboard/services/v13-ai-research.ts`, `GET /api/frontier/v13`):** Exposes all 6 engines and live `~/.shipwright/v13-telemetry.json` metrics.

## Consequences

- Every v13 formal guarantee (Z3 `#probe`, compiled Rust `dual-kernel-rs` `27/27`, Z3 `QF_LRA` DRO continuous drift) is verified non-mocked in `src/adapters/quality/v13-live-proofs.test.ts`.
- All new modules have zero extra runtime npm dependencies, obey F1–F12 (`≤ 300` LOC/file, `≤ 40` LOC/fn), and maintain `0/0` Biome and `0` ast-grep findings.
