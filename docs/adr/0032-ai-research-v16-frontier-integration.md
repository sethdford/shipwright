# 0032. AI-Research v16 Frontier Integration (CertifiedCascade, AutoSpec-Diff, ProofGlass, ProofSquash, SpecGuard Pro SARIF)

Status: accepted · Date: 2026-12-20 · Corrected: 2026-12-31

> **Correction (2026-12-31).** This record gave a `4.08×` lower cost and `0.00%` false accepts for Track 48. Both came
> from simulated model answers in `ai-research`. No real model was asked, so they say nothing about what a cascade saves
> or how often it is wrong. The Clopper–Pearson bound itself does not depend on them and stays in use.

## Context

After Shipwright v7.0.1 established the 6 zero-human-code-review pillars (ADR-0031), five additional formal-verification and inference-economics tracks matured in `sethdford/ai-research` (`v10.0.0`–`v16.0.0`, 591 Lean 4 theorems):

1. **Track 48 (`CertifiedCascade`)** — verifier-gated small-to-frontier inference cascades with exact finite-sample Clopper–Pearson conformal risk bounds (the bound is exact; see the correction below for the `4.08×` and `0.00%` that this line used to claim).
2. **Track 39 (`AutoSpec-Diff`)** — cross-version formal specification semantic implication checking (`head ∧ ¬base`) detecting silent spec weakening, binder-negation flips, and arithmetic underflow/division-by-zero traps.
3. **Tracks 34 & 38 (`ProofGlass` & `ProofGlass-Kernel`)** — multi-hop transitive call-graph taint propagation defeating stealth helper/alias bypasses.
4. **Track 40 (`ProofSquash`)** — reverse-reachability dead-node slicing, single-use helper chain contraction, and dominator cutset extraction for minimal human review blueprints.
5. **Product (`SpecGuard Pro`)** — polyglot scanning across Rust (Kani/Verus), C/C++ (with live Z3 `BitVec(64)` `malloc(n * sz)` wraparound witnesses), Solidity (CEI reentrancy, `tx.origin`, `delegatecall`, `vm.assume(false)`), Lean 4, and Anthropic Rattle/AnTT with OASIS SARIF 2.1.0 output for GitHub Code Scanning.

## Decision

Integrate all five engines directly into Shipwright's existing DDD bounded contexts as pure F1 domain modules wired into F2 use cases, CLI commands, PR proof artifacts, and `/api/frontier/v7`:

- **`intelligence` (`src/contexts/intelligence/domain/certified-cascade.ts`):** Zero-dependency exact Clopper–Pearson UCB (`clopperPearsonUcb`), cascade economics, fail-closed `decideCascadeStep`, and `shipwright model-route cascade`.
- **`planning` (`src/contexts/planning/domain/spec-diff.ts`):** Live Z3 QF_LIA weakening/tightening implication prover and `shipwright spec diff --base <old.md> --head <new.md>` (exit `2` on `WEAKENED`).
- **`quality` (`src/contexts/quality/domain/proofglass-taint.ts`):** Transitive symbol taint graph integrated directly into `scanSatisficingSignals` so `shipwright satisfix`, `G3_SATISFIX_100`, and CEGAR feedback automatically reject multi-hop stealth bypasses.
- **`governance` + `delivery` (`src/contexts/governance/domain/proofsquash-blueprint.ts`):** `shipwright exception blueprint` and automatic `review-blueprint.md` emission + PR body embedding whenever `G7_REVIEW_EXCEPTION` flags high-risk files.
- **`quality` (`src/contexts/quality/domain/polyglot-specguard.ts`, `sarif.ts`, `application/polyglot-prove.ts`):** `shipwright prove --polyglot <file> --sarif <out.sarif>` plus `--sarif <out.sarif>` across `shipwright prove`, `shipwright satisfix`, and `shipwright pcc`.

## Consequences

- Zero new runtime dependencies; all 5 domain engines stay pure F1 with `0` arch violations and `0` Biome errors.
- Teams can upload Shipwright findings directly into GitHub Code Scanning via SARIF 2.1.0 across TypeScript, Rust, C/C++, Solidity, Lean 4, and Rattle/AnTT repositories.
- Cost-sensitive fleets can run verifier-gated `haiku`/`flash` → `opus` cascades with finite-sample conformal error ceilings instead of uncalibrated LLM judges.
