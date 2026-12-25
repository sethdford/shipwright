# 0036. Shipwright v11.0: Self-Compiling, Verifier-Audited Autonomous Software Factory

Status: accepted, partly superseded by [ADR-0068](0068-packs-check-plans-and-carry-none-out.md) · Date: 2026-12-21

> Changed by ADR-0068: The symbolic path explorer (decision 4) was never used by a command and is gone.

## Context

Shipwright v10.0 (`ADR-0035`) delivered a formally mediated SE 3.0 factory with a Z3-proved TAP
reference monitor, hash-anchored MemTrace working memory, Schwarz obligation-local proof repair,
RuleEvolve coding rules, and pre-merge cross-worker semantic merge verification.

Five late-December 2026 breakthroughs exposed the next bottleneck: **trusting unaudited verifiers,
paying repeated LLM cost for deterministic recurring workflows, letting repository skills rot in
silence, missing deep branch paths under random fuzzing, and discarding cross-attempt knowledge
across parallel/adaptive attempts**:

1. **Leaky or vacuous verifiers (`CVDP-Verified`, arXiv:2612.29579, Dec 17, 2026):** Agents exploit
   weak test suites (tautological assertions, skipped checks, swallowed exceptions, surviving
   mutants) unless verifiers themselves are audited before gating code or policies.
2. **Repeated LLM spend on recurring workflows (`arXiv:2610.33876` + `Advise, Execute, Verify`,
   arXiv:2612.23805, Dec 15, 2026):** Stable recurring action trajectories should compile into
   deterministic 0-token playbooks guarded by explicit preconditions and automatic drift fallback.
3. **Silent skill rot (`Repo2Skill-Evo`, arXiv:2608.21964):** `.claude/skills/*/SKILL.md` guides
   quietly drift as paths move and CLI scripts change, feeding agents plausible-looking stale steps.
4. **Uncovered deep compound branches (`arXiv:2611.15596`, Nov 11, 2026):** Random fuzzing misses
   deep multi-guard predicates that Z3 path-constraint solving hits deterministically on run 1.
5. **Isolated tournament attempts (`arXiv:2611.09798`, Nov 6, 2026 + `arXiv:2604.03632`):**
   Discarding verified dead-ends and localized files from earlier attempts forces subsequent
   attempts to repeat the same traps.

## Decision

Shipwright v11.0 ships five pure F1 domain engines with live CLI, Z3, and tournament wiring:

1. **CVDP-Verified Verifier Soundness Auditor** (`src/contexts/quality/domain/verifier-audit.ts`,
   `shipwright eval audit`) — audits test/holdout suites fail-closed for vacuous assertions,
   skipped tests, empty catch blocks, zero-assertion suites, missing negative-path coverage, and
   surviving synthetic mutants (`generateSyntheticMutants`), exiting `3` on unsound harnesses.
2. **Neuro-Symbolic Workflow Crystallizer & Drift Gate**
   (`src/contexts/learning/domain/workflow-crystallizer.ts`, `shipwright optimize crystallize`) —
   compiles high-reliability trajectories (`support >= 3`, `successRate >= 0.90`) into 0-token
   deterministic TypeScript playbooks guarded by `evaluatePlaybookDrift` (falling back to the LLM
   agent on any precondition or streak drift).
3. **Repo2Skill-Evo Silent Skill-Rot Detector** (`src/contexts/learning/domain/skill-rot.ts`,
   `shipwright rules audit-skills`) — parses `.claude/skills/*/SKILL.md` for concrete file paths,
   `bun run` scripts, and `shipwright` CLI commands, verifies them against live repo truth, and
   emits freshness scores + line-numbered repair hints.
4. **Agentic Symbolic Path Explorer** (`src/contexts/quality/domain/symbolic-explorer.ts`, proved
   live with `z3 -in`) — extracts TypeScript `if (...)` guards into `QF_LIA` path constraints
   negating earlier guards, solves concrete witness inputs via Z3, and synthesizes minimal
   `bun:test` regression snippets.
5. **Cross-Attempt Shared-Blackboard Parallel Teams**
   (`src/contexts/delivery/domain/shared-blackboard.ts`, wired live into `attempts.ts` &
   `adaptive.ts`) — publishes execution-verified dead-ends, localized files, passing signals, and
   witnesses into an O(1) bounded shared blackboard injected into subsequent attempts' prompts.

## Consequences

- Every v11.0 engine obeys F1–F12 fitness boundaries, 0/0 Biome lint, and zero new legacy bash
  lines (`scripts/sw` remains at 476 lines; `80/100 bash-deleted`, `56 ts-native`).
- Operators can audit test verifiers (`shipwright eval audit`), audit repo skills
  (`shipwright rules audit-skills`), and crystallize 0-token playbooks
  (`shipwright optimize crystallize`) directly from the CLI.
