# 0029. Shipwright v6.0 — Beyond-the-Frontier Self-Verifying Agent Factory

Status: accepted · Date: 2026-12-19

## Context

By v5.0 Shipwright completed its 100/100 bash-to-TypeScript DDD port (`0` remaining bash command scripts, `26/26` zero-baseline AST fitness rules enforced at `severity: error`) and established Level 5 autonomy primitives (Z3/Rattle proofs, Autonomous SRE, AI Lead/Spec-Sync, Architectural Immune System, and Merge Train).

To surpass the 2026–2027 autonomous software engineering frontier, five fundamental gaps remained:
1. Single-trajectory prompt/harness patches overfit to individual failing issues and a single model backbone.
2. Hand-authored formal specifications do not scale to arbitrary TypeScript domain modules.
3. Unit mocks miss real HTTP/SaaS/webhook latency and failure cascades that happen in production.
4. Post-hoc diff inspection catches unsafe actions only after an agent has already tampered with tests, modified protected workflows, or blown blast-radius budgets.
5. Binary human-vs-autonomous review wastes senior engineer time on trivial proven changes while providing raw diffs instead of concise decision briefs on genuinely ambiguous changes; meanwhile static eval suites plateau without self-generated hard cases.

## Decision

Implement the five **Shipwright v6.0 Beyond-the-Frontier** pillars inside Shipwright's Clean Architecture DDD bounded contexts (pure F1 domains, port-only F2 use cases, thin CLI commands, and live non-mocked E2E verification):

1. **Pillar 1 — MGM Cross-Lineage Scaffold Evolution (`src/contexts/learning/domain/mgm-evolve.ts`, `shipwright evolve-harness --mode mgm|hybrid`)**:
   MAP-Elites niche-diverse archive selection, multi-trajectory reaction-norm mutation, cross-lineage hybridization, and multi-family cross-backbone transfer verification.
2. **Pillar 2 — Automated Neuro-Symbolic Spec Synthesis & Proof-Search Tree (`src/contexts/quality/domain/spec-synth.ts`, `shipwright prove --synthesize <file.ts>`)**:
   Extracts exported TypeScript functions and numeric/bounds guards, synthesizes valid Z3 SMT-LIB2 obligations plus Anthropic Rattle `#[total]` contract stubs, and executes bounded counterexample-guided precondition refinement via live Z3.
3. **Pillar 3 — Ephemeral Production-Twin Sandboxes (`src/contexts/delivery/domain/twin-env.ts`, `src/adapters/delivery/local-twin-runtime.ts`, `shipwright twin plan|verify|chaos`)**:
   Spins up ephemeral loopback HTTP SaaS and webhook twin servers with deterministic replay, chaos latency/503 fault injection, SLO p95/error-rate evaluation, and optional live Postgres reachability probing.
4. **Pillar 4 — RefineAct Runtime Action Verifier & Computer-Use Behavioral Proof (`src/contexts/governance/domain/action-verifier.ts`, `shipwright guard`; `src/contexts/quality/domain/browser-proof.ts`, `shipwright proof browser`)**:
   A pre-execution temporal safety automaton that blocks protected-path writes, test tampering, secret exfiltration, shell injection, and cumulative blast-radius spikes mid-turn, paired with SSRF-guarded live HTTP/DOM verification producing SHA-256 evidence digests.
5. **Pillar 5 — Risk-Calibrated Dim-Factory Escalation & SAGE 4-Agent Adversarial Self-Play (`src/contexts/intelligence/domain/escalation-policy.ts`, `shipwright escalate`; `src/contexts/learning/domain/self-play.ts`, `shipwright self-play`)**:
   Scores Blast Radius x Spec Ambiguity x Proof Strength to choose between zero-touch `auto_merge`, `async_notify`, a 30-second `human_brief`, or fail-closed `hard_block`; pairs with Challenger/Planner/Solver/Critic adversarial self-play guarded by a Curriculum Drift Guard clamping pass rates inside the 35%–75% learning band.

All five pillars are surfaced on `GET /api/frontier/v6` in the Dashboard and verified live without mocks in `tools/ci/live-frontier-e2e.ts`.

## Consequences

- **Positive:** Every capability is strictly isolated under F1–F12/D1–D4 architecture checks (`bun run arch`), zero-baseline AST rules, and non-mocked E2E verification (`bun tools/ci/live-frontier-e2e.ts`).
- **Trade-offs:** Adds four `ts-native` CLI commands (`twin`, `guard`, `escalate`, `self-play`) plus new modes on `evolve-harness`, `prove`, and `proof`; all generated CLI docs and router checks remain synchronized via `bun run docs:gen` and `bun run port:check`.
