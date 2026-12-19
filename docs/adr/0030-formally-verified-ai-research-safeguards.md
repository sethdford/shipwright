# 0030. Formally Verified Safeguards from `ai-research` (SpecGuard, PatchGuard 10-CVE, DecisionDiff, Claim DAG, BFT-SpecGuard, Kill-First BOED, BH-FDR & Queue Stability)

Status: accepted · Date: 2026-12-19

## Context

Even with v6.0's grounded AST/Z3 prover, MGM evolution, RefineAct action verifier, production-twin sandboxes, and SAGE self-play (ADR-0029), seven subtle failure modes remain in autonomous software factories unless mathematically closed:

1. **Vacuous proofs & contract weakening**: an agent can trivially obtain Z3 `unsat` by writing contradictory `@requires` preconditions or weakening `@ensures` clauses.
2. **Shallow security patches**: syntactic regex guards (e.g., `startsWith(root)` without trailing `/` or bounding width/height without overflow checks) pass unit tests while leaving CVE root causes exploitable.
3. **Silent behavioral decisions**: diffs that alter thresholds, caps, retry budgets, guards, or error handling without disclosing the choice in the PR manifest bypass human review.
4. **Cascading proof invalidation**: when a foundational check (e.g., diff integrity or formal proof) fails, downstream claims ("safe to auto-merge") must be transitively tainted with an explicit counterfactual blast radius.
5. **Correlated LLM peer juries**: $N$ LLM reviewers sharing correlation $\rho$ collapse to $N_{\text{eff}} = N / (1 + (N - 1)\rho)$ effective independent votes, making majority voting vulnerable to correlated collusion.
6. **Flat verification cost**: running expensive LLM review or chaos twins before cheap deterministic falsification checks wastes budget on diffs that fail immediately.
7. **Multiple-testing false promotions & unstable remediation queues**: evaluating $m$ harness variants at unadjusted $\alpha$ inflates false positives ($\mathbb{E}[\text{FP}] = m\alpha$), unslashed spec-gaming genomes pollute archives, and queues diverge whenever arrival rate $\lambda \ge \mu$.

## Decision

Port all seven formally verified algorithms from `sethdford/ai-research` into Shipwright's pure domain layers (F1) and wire them into live CLI commands, delivery pipelines, evolution archives, daemon metrics, and the v6.0 Dashboard Control Plane:

1. **SpecGuard Anti-Vacuity & Spec-Lock** (`src/contexts/quality/domain/spec-lock.ts`, `application/spec-synth.ts`, `shipwright prove --synthesize` / `--spec-lock`):
   - Before accepting `unsat` on any Z3 obligation, verify precondition satisfiability by stripping the negated postcondition; reject unsatisfiable preconditions with `vacuity: "unsatisfiable_preconditions"`.
   - Enforce contract locking across diffs, catching `contract-deleted`, `function-renamed-escape`, `ensures-weakened`, `requires-strengthened`, and `vacuous-or-tautology-contract`.
2. **PatchGuard-Lean 10-CVE Symbolic Verifier** (`src/contexts/quality/domain/patch-guard.ts`, `application/patch-guard.ts`, `shipwright prove --cve <file.ts>`):
   - Compile 10 real CVE security-invariant SMT-LIB2 templates (`CVE-2007-4559`, `CVE-2022-40898`, `CVE-2023-24329`, `CVE-2020-26116`, `CVE-2023-32681`, `CVE-2023-44271`, `CVE-2022-36087`, `CVE-2023-43804`, `CVE-2024-21503`, `CVE-2023-38325`) distinguishing `vulnerable`, `shallow_bypass`, and `proved_safe` while verifying benign-input preservation; persist `~/.shipwright/patchguard-audit.json`.
3. **DecisionDiff Silent-Decision Auditor** (`src/contexts/delivery/domain/decision-diff.ts`, `application/pipeline-stage-v6.ts`):
   - Detect undisclosed threshold/cap mutations, removed guards/filters, weakened error handling, and policy/weight overrides with 0% false positives on comments/refactors; feed undisclosed summaries directly into Dim-Factory `openAmbiguities` to force `human_brief` escalation.
4. **JADE-1 Claim-Invalidation DAG** (`src/contexts/delivery/domain/claim-dag.ts`, `domain/proof-receipt.ts`):
   - Model pipeline verification gates as a causal claim DAG with Kahn topological evaluation, cycle detection, transitive root-cause taint propagation, `trustScorePct`, and counterfactual blast radius rendered in every PR `ProofReceipt`.
5. **BFT-SpecGuard Governance Arbiter** (`src/contexts/governance/domain/bft-specguard.ts`, `application/guard.ts`, `shipwright guard bft`):
   - Enforce asymmetric 1-honest-deterministic-verifier sufficiency (`SwarmBFT.lean`): any single failing deterministic verifier unconditionally vetoes even 100% LLM peer-jury consensus. Report effective independent judges $N_{\text{eff}} = N / (1 + (N - 1)\rho)$ and negative-EV slashing economics ($R < S \cdot p_{\text{detect}}$); append verdicts to `~/.shipwright/guard-audit.jsonl`.
6. **Kill-First BOED Verification Ladder** (`src/contexts/delivery/domain/kill-first-boed.ts`, `application/pipeline-stage-v6.ts`):
   - Order falsification probes by descending kill-power per dollar ($p_{\text{kill}} / \text{cost}$) gated by Theorem 9 dominance ($c_1 < p_{\text{kill}} \cdot c_2$, `MixedCodesBOED.lean`) and report expected BOED cost savings in `ProofReceipt`.
7. **BH-FDR Calibration, Negative-EV Genome Slashing & Queue Stability** (`src/contexts/learning/domain/fdr-calibration.ts`, `application/evolve-harness.ts`, `application/mgm-archive.ts`, `src/contexts/orchestration/domain/queue-stability.ts`, `application/daemon-metrics.ts`):
   - Gate multi-variant harness promotions with exact Benjamini–Hochberg step-up FDR control (`SelectionBias.lean`, `OverdensityBias.lean`).
   - Automatically slash genomes observed with `spec_gaming`, `vacuous_spec`, `refineact_denied`, `test_cheat`, or `proof_cheat` failures (`-35` fitness + `[slashed:<reason>]`).
   - Report live PatchGuard $\mu > \lambda$ queue stability (`stable | saturated | diverging`), M/M/1 steady-state depth $\rho / (1 - \rho)$, and concurrency scaling multiplier in `shipwright daemon metrics` and `/api/frontier/v6`.

## Consequences

- **Stronger mathematical guarantees**: vacuous specs, shallow CVE bypasses, silent behavioral changes, correlated LLM approval storms, and noisy multi-variant promotions now fail closed with concrete machine-checkable witnesses.
- **Full v6.0 Control Plane visibility**: `GET /api/frontier/v6` and the Dashboard UI surface live PatchGuard CVE proof counts, BFT deterministic vetoes, and queue stability alongside MGM generation, RefineAct audits, and SAGE self-play rounds.
- **Zero architecture debt**: all domain modules are pure F1 (no I/O, no cycles, files ≤ 300 LOC, functions ≤ 40 LOC) and verified live in `tools/ci/live-frontier-e2e.ts`.
