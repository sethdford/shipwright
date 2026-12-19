# Shipwright Strategy

> Living document. Read by the strategic intelligence agent to guide autonomous product development.
> Last human review: 2026-12-19 (Shipwright v6.0 Beyond-the-Frontier)

## Vision

Make autonomous software delivery accessible to every developer. Shipwright is the definitive **Beyond-the-Frontier Self-Verifying Agent Factory** for Claude Code agent teams — turning GitHub issues and production alerts into formally verified, twin-tested, RefineAct-guarded, and cryptographically attested pull requests inside verifiable trust boundaries.

## Mission

Build a system that improves **only through measured evidence** — where every pipeline run is gated by fail-closed safety controls, pre-execution action verifiers, patch-only trust boundaries, auto-synthesized neuro-symbolic formal proofs, and paired evaluations rather than unmeasured heuristics.

## Current State (Shipped in v5.0–v6.0 — Do NOT Re-File These)

- **100/100 TypeScript DDD modular monolith (`100/100` bash commands ported, `71/71` parity-green, `29` legacy bash scripts deleted, `0` bash commands remaining, `41` TS-native commands, `0` baselined AST findings across all 26/26 hard-error rules)**: Strict TypeScript on Bun (`src/`) organized into 11 Clean Architecture bounded contexts (`delivery`, `governance`, `integrations`, `intelligence`, `learning`, `observability`, `orchestration`, `planning`, `platform`, `quality`, `teams`) with executable architecture fitness rules (F1–F12) and `scripts/sw` routing 100% of commands to `run_ts` (ADR-0001..0004, ADR-0008).
- **Durable, fenced state (M1 SQLite + M3 PostgreSQL 16)**: `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with `FenceToken` + `IdempotencyKey` are ALREADY implemented and verified by contract tests, DST, and live Postgres 16 CI (`src/adapters/durability/sqlite/` & `postgres/`, ADR-0005, ADR-0026).
- **Fail-closed safety controls**: `shipwright gates`, `breaker`, `budget`, `intake`, and `pause`/`resume` gate every dispatch in both daemon and CI workflows (ADR-0007).
- **v5.0 Neuro-Symbolic Formal Verification & Rattle/AnTT**: `shipwright prove` verifies SMT-LIB2 invariants via live Z3 and supports optional Anthropic Rattle/AnTT (`--backend auto|z3|rattle`) with a process-isolated TypeScript JSON-IPC bridge and proof-cheating diff audit (ADR-0027, ADR-0028).
- **v5.0 Closed-Loop Autonomy**: `shipwright sre` + `/api/sre/trigger`, `shipwright lead` / `spec-sync`, `shipwright immune`, and `shipwright merge-train`.
- **v6.0 Beyond-the-Frontier Self-Verifying Agent Factory (ADR-0029)**:
  - **Pillar 1 — MGM Cross-Lineage Scaffold Evolution** (`shipwright evolve-harness --mode mgm|hybrid`): MAP-Elites archive parent selection, multi-trajectory reaction-norm mutation, cross-lineage hybridization, and multi-family cross-backbone transfer gating.
  - **Pillar 2 — Automated Neuro-Symbolic Spec Synthesis** (`shipwright prove --synthesize <file.ts>`): extracts TypeScript functions/guards, synthesizes Z3 SMT-LIB2 + Rattle `#[total]` contracts, and runs bounded counterexample-guided proof-search tree refinement.
  - **Pillar 3 — Ephemeral Production-Twin Sandboxes** (`shipwright twin plan|verify|chaos`): live loopback HTTP SaaS/webhook twins, deterministic replay, chaos fault injection, and SLO verification.
  - **Pillar 4 — RefineAct Runtime Action Verifier & Browser Proof** (`shipwright guard check|simulate|policy`, `shipwright proof browser --url <url>`): pre-execution temporal safety automaton blocking protected-path writes, test tampering, secret exfiltration, and blast-radius spikes mid-turn, plus SSRF-guarded live HTTP/DOM behavioral proof with SHA-256 digests.
  - **Pillar 5 — Risk-Calibrated Dim-Factory Escalation & SAGE Self-Play** (`shipwright escalate assess|brief`, `shipwright self-play run|curriculum`): Blast Radius × Ambiguity × Proof Strength scorer emitting zero-touch `auto_merge` vs 30-second human decision briefs, plus Challenger/Planner/Solver/Critic 4-agent adversarial self-play with Curriculum Drift Guard.
- **v6.0 Formally Verified Safeguards from `ai-research` (ADR-0030, PRs #8983–#8996)**:
  - SpecGuard anti-vacuity & Spec-Lock (`shipwright prove --synthesize|--spec-lock`), PatchGuard 10-CVE live Z3 verifier (`--cve`), DecisionDiff silent-decision auditor, JADE-1 Claim DAG receipts, BFT-SpecGuard deterministic veto (`shipwright guard bft`), Kill-First BOED verification ladder, BH-FDR calibration + automatic `-35` spec-gaming genome slashing, PatchGuard `μ > λ` queue stability (`daemon metrics` + `/api/frontier/v6`), `BREAKER-001` & `F10-001` built-in Z3 presets (5 live theorems), scoped blast-radius guard (`#8993`), hard model-family decorrelation (`#8994`), and structural `<UNTRUSTED_DATA>` turn isolation (`#8995`).
- **Control Plane Studio Dashboard & Modular Route Layer**: Operator views, 14 modular `dashboard/routes/*.ts` handlers (`alerts`, `analytics`, `frontier`, `gates`, `github-auth`, `interventions`, `join`, `logs`, `machines`, `memory`, `notifications`, `quality`, `team`, `telemetry`), `/api/frontier/v6`, interactive HITL + SSE trace streaming, A2A v1.0 task server, native Shipwright MCP JSON-RPC 2.0 server, and M3 Postgres reader (`dashboard/server.ts` reduced `4,621 → 2,176` LOC).

## Strategic Priorities (Post-v6.0)

### P0: Retire Legacy Bash Scripts (`parity-green` → `bash-deleted`)

All `100/100` CLI commands now execute in TypeScript (`scripts/sw` → `run_ts`). Next phase: migrate remaining internal bash library callers to TypeScript ports and cleanly delete superseded `scripts/sw-*.sh` files once no test or helper references them.

### P1: Finish Decomposing `dashboard/server.ts` (`2,176` → `< 600` LOC)

`dashboard/server.ts` is down from `4,621 → 2,176` LOC and `routeRequest` from `2,436 → 411` LOC via 14 modular `dashboard/routes/*.ts` handlers. Remaining work: extract data-loading & WebSocket bootstrap helpers into `dashboard/services/` until `dashboard/server.ts` is a thin entry point (< 600 LOC).

### P2: Wire Deep Enforcement of Hardened Policies Across Live Adapters

- Wire `evaluateScopedBlastRadius` (`#8993`), `enforceReviewerDecorrelation` (`#8994`), and `isolateUntrustedInput` (`#8995`) into every remaining CLI/pipeline adapter call site and pair-ratchet their impact on real PRs
- Move event-driven GitHub webhook intake (`#8825`) ahead of polling where webhooks are configured

### P3: Neuro-Symbolic & Rattle Formal Verification Expansion

- Expand `spec/rattle/shipwright_invariants/` to mirror `BREAKER-001` and `F10-001` alongside speculative merge-train safety
- Expand paired holdout evaluation corpora (`shipwright eval` / `bench`) and promote `shipwright route` policies only on paired-ratchet wins

### P4: Distribution, Release Hygiene & Live Self-Hosting

- Keep npm (`shipwright-cli`), Homebrew tap (`sethdford/homebrew-shipwright`), GitHub Releases, Starlight docs, and `llms.txt` cleanly published and synchronized
- Keep live GitHub Actions self-hosting (`Shipwright Dispatch`, `Shipwright Label Dispatch`, `Shipwright Pipeline`, `Shipwright Strategic Intelligence`, `M3 Postgres Durability E2E` with live Z3, parallelized `TypeScript check`) green and fast

## Technical Principles

1. **TypeScript on Bun, Clean DDD** — all 112 commands live in `src/` behind Clean Architecture boundaries (`F1–F12`, 0 Biome diagnostics)
2. **Fail-closed trust boundaries** — agents never hold GitHub tokens or permission bypasses (F9); agent output crosses into the trusted checkout only as a judged patch (ADR-0011)
3. **Executable fitness functions** — architecture, safety, and documentation invariants are enforced by `bun run check` with zero baselined debt (ADR-0008)
4. **Durable, fenced state** — run state flows through `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with lease fence tokens and idempotency keys (ADR-0005, F10)
5. **Measured adaptation only** — every adaptive decision logs its inputs and ships only after winning a paired ratchet + BH-FDR check (ADR-0009, ADR-0014, ADR-0030)
6. **Hermetic tests** — every test uses isolated environments (`createTestEnv()` / `sw_test_isolate`), never touching real `$HOME`, `~/.gitconfig`, or tmux

## What We're NOT Building

- GUI desktop application (CLI-first, web dashboard for monitoring)
- Enterprise SaaS platform (open source, self-hosted)
- General CI/CD replacement (orchestration layer, not a build system)

## Feedback Signals

The strategic agent should consider these data sources:

- **Migration progress**: `docs/plans/port/progress.json` (`0` remaining `bash` entries; `71` `parity-green` legacy scripts ready for `bash-deleted` retirement), `tools/arch/arch-baseline.json`, `tools/arch/findings-baseline.json` (`{}`)
- **Delivery scorecard & eval ratchet**: `shipwright scorecard`, `shipwright eval`, `shipwright bench`
- **Pipeline events & DORA metrics**: success/failure rates, stage durations, failure classes, lead time, MTTR, queue stability (`μ > λ`)
- **Open issues & live CI**: active P1/P2 bugs, failing CI/E2E runs, recurring failure patterns
- **Cost & routing logs**: token usage, cost per successful pipeline, applied `shipwright route` decisions & model decorrelation logs
