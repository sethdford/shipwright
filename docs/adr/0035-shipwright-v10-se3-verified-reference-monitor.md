# 0035. Shipwright v10.0: SE 3.0 Formally Verified Reference Monitor, Provenance Memory & Semantic Merge Verification

Status: accepted, partly superseded by [ADR-0068](0068-packs-check-plans-and-carry-none-out.md) · Date: 2026-12-21

> Changed by ADR-0068: The Schwarz proof repair (decision 3) was never used by a command and is gone.

## Context

Shipwright v9.2 (`PR #9085`–`#9093`) established Probe-and-Resume execution critics, Cheap AST
exploration with BATS test-time scaling, trajectory-folded working memory, Run-Ledger adversarial
rubrics, and closed-loop isolated worktree holdout evaluation (`shipwright eval mine` → `eval run`
→ `eval score`, proved live at 100% `pass^1`).

Late-2026 systems research identified five deeper failure modes that separate prompt-disciplined
factories from true **Software Engineering 3.0 (SE 3.0)** formally mediated factories:

1. **Tool-call policy bypass under prompt injection (`TAP`, arXiv:2612.19882, Dec 2026):** Prompt
   instructions and post-hoc checks cannot prevent an agent from executing forbidden tool calls
   after reading untrusted content. Complete harness-side mediation over immutable call state is
   required, with a machine-checked proof that no admitted transition violates SOP invariants.
2. **Stale pre-edit observations in multi-iteration loops (`MemTrace`, arXiv:2610.04838, Oct 2026):**
   Rolling text summaries continue quoting file facts after later iterations modify or delete those
   files, causing agents to act on invalidated mental models.
3. **Whole-file proof-repair bloat & unverified solver verdicts (`Schwarz`, arXiv:2608.30803 &
   arXiv:2611.28704):** Dumping full SMT files into LLM repair turns wastes context and trusting a
   solver's `sat` label without independently evaluating the extracted witness admits spurious loops.
4. **Static, inflating coding rules (`RuleEvolve`, arXiv:2610.00650, NeurIPS 2026):** `CLAUDE.md` /
   `AGENTS.md` rule sets grow monotonically with unmeasured prose unless mutations are proposed
   from recurring ledger failures, compressed/pruned under a token budget, and promoted fail-closed
   only when a paired holdout `eval ratchet` accepts.
5. **Disjoint-file semantic merge conflicts in parallel worker DAGs (`arXiv:2611.02285`, Nov 2026 &
   `arXiv:2605.20563`):** Two parallel workers editing completely disjoint files pass git textual
   merge cleanly even when Worker A changes an exported function's required arity or removes a field
   that Worker B's added code calls.

## Decision

Shipwright v10.0 ships five pure F1 domain engines with live MCP, build-loop, Z3, CLI, and
patch-integrator wiring:

1. **TAP Formally Verified Tool-Call Reference Monitor**
   (`src/contexts/governance/domain/reference-monitor.ts`, wired live into
   `src/contexts/integrations/domain/mcp-server.ts` & `src/cli/commands/mcp-server.ts`) —
   deterministic harness-side mediation enforcing `SOP-NO-CREDENTIAL-OR-BYPASS`,
   `SOP-PROTECTED-PATH`, `SOP-TEST-BEFORE-COMPLETE`, and `SOP-UNTRUSTED-TAINT`, backed by a live
   Z3 QF_LIA soundness proof (`compileMonitorSoundnessSmt2()` → `unsat` / `PROVED_SOP_SOUND`) and
   200-step adversarial differential fuzzing (100% CSR).
2. **MemTrace State-Consistent Provenance Memory Graph**
   (`src/contexts/delivery/domain/mem-trace.ts`, wired live into `GitLoopOps.changedFileHashes`,
   `loop-frontier.ts`, and `loop.ts`) — anchors every loop trace to live `(path, hash)` digests,
   deterministically evicts traces whenever an anchored file changes or is deleted, and injects
   explicit stale-eviction warnings into the builder's next prompt.
3. **Schwarz Obligation-Local Solver-Aware Proof Repair & Independent Witness Checker**
   (`src/contexts/quality/domain/schwarz-repair.ts`, verified live with `z3 -in`) — parses Z3
   `(get-model)` counterexamples, independently evaluates the target predicate against concrete
   bindings with zero trust in the solver, escalates SMT theories (`QF_LIA` → `QF_NIA` → `QF_BV` →
   `AUFLIA`) on `unknown`/`timeout`, and renders tight obligation-local repair directives.
4. **RuleEvolve Eval-Ratcheted Self-Evolving Coding Rules**
   (`src/contexts/learning/domain/rule-evolve.ts`, `shipwright rules evolve`) — synthesizes rules
   for recurring failure signatures, compresses bloated rules, prunes low-value rules to fit a
   token budget while preserving `protected: true` safety rules, and fails closed unless paired
   holdout `eval ratchet` accepts.
5. **Pre-Merge Cross-Worker Semantic Merge-Conflict Verifier**
   (`src/contexts/delivery/domain/semantic-merge.ts`, wired fail-closed into
   `integrateWorkerPatches`) — extracts breaking exported contract changes (`removed_export`,
   `arity_change`, `field_removed`) from each worker's diff and flags any other disjoint worker's
   added calls/accesses before merge (`clean: false`).

## Consequences

- All five engines preserve strict F1–F12 fitness boundaries, 0/0 Biome lint, and full `bun run
  check` verification with live `z3 -in` proofs.
- Shipwright now provides 56 `ts-native` commands (`100/100` bash commands ported, `80/100`
  `bash-deleted`), a tighter `scripts/sw` F7 baseline (`476` lines), and complete end-to-end
  closed-loop evaluation (`eval mine` → `eval run` → `eval score` → `rules evolve`).
