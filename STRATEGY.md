# Shipwright Strategy

> Living document. Read by the strategic intelligence agent to guide autonomous product development.
> Last human review: 2026-12-19 (Shipwright v5.0.0)

## Vision

Make autonomous software delivery accessible to every developer. Shipwright is the definitive **Level 5 AI-Led Autonomous Software Factory** for Claude Code agent teams — turning GitHub issues and production alerts into formally verified, tested, reviewed, and attested pull requests inside verifiable trust boundaries.

## Mission

Build a system that improves **only through measured evidence** — where every pipeline run is gated by fail-closed safety controls, patch-only trust boundaries, neuro-symbolic formal proofs, and paired evaluations rather than unmeasured heuristics.

## Current State (Shipped in v5.0.0 — Do NOT Re-File These)

- **TypeScript modular monolith (`80/100` commands ported, `51/51` parity-green, `29` legacy bash scripts deleted, `37` TS-native commands)**: Strict TypeScript on Bun (`src/`) with executable architecture fitness rules (F1–F12) and strangler routing via `scripts/sw` and `docs/plans/port/progress.json` (ADR-0001..0004, ADR-0008). Core commands **`pipeline`, `loop`, `daemon`, `worktree`, `fleet`, `status`, `dora`, `vitals`, `logs`, `heartbeat`, `checkpoint`, `memory`, `cost`, `triage`, `decompose`, `ci`, `checks`, `pr`, `context`, `evidence`, `fix`, `doctor`, `cleanup`, `reaper`, `prep`** are ALREADY ported to TypeScript.
- **Durable, fenced state (M1 SQLite + M3 PostgreSQL 16)**: `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with `FenceToken` + `IdempotencyKey` are ALREADY implemented and verified by contract tests, DST, and live Postgres 16 CI (`src/adapters/durability/sqlite/` & `postgres/`, ADR-0005, ADR-0026).
- **Fail-closed safety controls**: `shipwright gates`, `breaker`, `budget`, `intake`, and `pause`/`resume` gate every dispatch in both daemon and CI workflows (ADR-0007).
- **v5.0 Neuro-Symbolic Formal Verification & Rattle/AnTT**: `shipwright prove` verifies SMT-LIB2 invariants via live Z3 and supports optional Anthropic Rattle/AnTT (`--backend auto|z3|rattle`) with a process-isolated TypeScript JSON-IPC bridge and proof-cheating diff audit (ADR-0027, ADR-0028).
- **v5.0 Closed-Loop Autonomy**: `shipwright sre` + `/api/sre/trigger` (idempotent P0/P1 remediation queue), `shipwright lead` / `spec-sync` (DAG planner + bidirectional drift gate), `shipwright immune` (prose-to-`ast-grep` rule compiler + entropy scorer), `shipwright merge-train` (speculative conflict waves + Merkle agent-transcript provenance on `ProofReceipt` + automatic anti-gaming worktree history scrubbing).
- **Trust boundaries, attestations & quality primitives**: Patch handoff (ADR-0011), Ed25519 + keyless Sigstore OIDC `ProofReceipt` attestations, spec-first acceptance tests (ADR-0015), diff-scoped mutation testing, exploit-gated redteam, learned merge verifier (ADR-0012, ADR-0018), build-stage tournaments, run-the-app proof (ADR-0019), and PR steward (ADR-0017).
- **Control Plane Studio Dashboard & Protocols**: Operator views (Triage, Runs + Evidence, Agents, Safety, Cost & DORA, v5.0 Autonomy Command), interactive HITL + SSE trace streaming, A2A v1.0 task server, native Shipwright MCP JSON-RPC 2.0 server, and M3 Postgres reader (`dashboard/`).

## Strategic Priorities (Post-v5.0.0)

### P0: Complete the Strangler Migration (`80/100` → `100/100`)

Finish retiring the final `20` legacy bash commands in `docs/plans/port/progress.json` and drive architecture debt to zero.

- **7 pure-CLI commands ready to port next**: `session`, `recruit`, `docs`, `decide`, `init`, `intelligence`, `github` (port into their Clean Architecture contexts with parity suites, flip `scripts/sw` to `run_ts`)
- **13 bash-internal-coupled commands to modernize & port**: `changelog`, `deploy`, `release`, `predict`, `strategic`, `upgrade`, `db`, `setup`, `tracker`, `webhook`, `discovery`, `pipeline-composer`, `pm`
- Burn down the remaining baselined findings in `tools/arch/findings-baseline.json` (especially `F11` `| grep -q` and `sh -c` in legacy scripts) to zero

### P1: Decompose `dashboard/server.ts` `routeRequest` Monolith

`dashboard/server.ts` is down to `4,192` LOC (6 of 7 oversized functions extracted), with `routeRequest` (`2,436` LOC) remaining.

- Split `routeRequest` into focused route modules under `dashboard/routes/` (`pipelines.ts`, `fleet.ts`, `interventions.ts`, `settings.ts`, `webhooks.ts`) with Vitest unit tests
- Ratchet `tools/arch/arch-baseline.json` down after each extraction until `dashboard/server.ts` is a thin HTTP/WS bootstrap (< 600 LOC)

### P2: Trust-Boundary & Anti-Gaming Hardening

- Enforce a blast-radius guard in the build loop (refuse/revert patches with disproportionate deletions or out-of-scope churn)
- Upgrade prompt-injection defense from phrase matching toward structural turn isolation (`#8824`)
- Decorrelate review and judge models from the builder model family across all pipeline stages (`#8819`)

### P3: Neuro-Symbolic & Rattle Formal Verification Expansion

- Expand `spec/rattle/shipwright_invariants/` and Z3 SMT-LIB2 theorems to cover speculative merge-train safety, idempotent GitHub side effects (F10), and budget circuit-breaker monotonicity
- Wire automatic `shipwright prove --backend auto` artifact generation into the pipeline `verify`/`test` stage so every PR carries a fresh machine-checked `formalProof`
- Expand paired holdout evaluation corpora (`shipwright eval` / `bench`) and promote `shipwright route` policies only on paired-ratchet wins

### P4: Distribution, Release Hygiene & Live Self-Hosting

- Keep npm (`shipwright-cli`), Homebrew tap (`sethdford/homebrew-shipwright`), GitHub Releases, Starlight docs, and `llms.txt` cleanly published and synchronized
- Keep live GitHub Actions self-hosting (`Shipwright Dispatch`, `Shipwright Label Dispatch`, `Shipwright Pipeline`, `Shipwright Strategic Intelligence`, `M3 Postgres Durability E2E` with live Z3) green and fast

## Technical Principles

1. **TypeScript on Bun, strangler migration** — new capabilities land in `src/` behind Clean Architecture boundaries; legacy bash stays Bash 3.2 compatible until ported and deleted
2. **Fail-closed trust boundaries** — agents never hold GitHub tokens or permission bypasses (F9); agent output crosses into the trusted checkout only as a judged patch (ADR-0011)
3. **Executable fitness functions** — architecture, safety, and documentation invariants are enforced by `bun run check` and ratcheted, never suppressed (ADR-0008)
4. **Durable, fenced state** — run state flows through `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with lease fence tokens and idempotency keys (ADR-0005, F10)
5. **Measured adaptation only** — every adaptive decision logs its inputs and ships only after winning a paired ratchet (ADR-0009, ADR-0014)
6. **Hermetic tests** — every test uses isolated environments (`createTestEnv()` / `sw_test_isolate`), never touching real `$HOME`, `~/.gitconfig`, or tmux

## What We're NOT Building

- GUI desktop application (CLI-first, web dashboard for monitoring)
- Enterprise SaaS platform (open source, self-hosted)
- General CI/CD replacement (orchestration layer, not a build system)

## Feedback Signals

The strategic agent should consider these data sources:

- **Migration progress**: `docs/plans/port/progress.json` (`20` remaining `bash` entries), `tools/arch/arch-baseline.json`, `tools/arch/findings-baseline.json`
- **Delivery scorecard & eval ratchet**: `shipwright scorecard`, `shipwright eval`, `shipwright bench`
- **Pipeline events & DORA metrics**: success/failure rates, stage durations, failure classes, lead time, MTTR
- **Open issues & live CI**: active P1/P2 bugs, failing CI/E2E runs, recurring failure patterns
- **Cost & routing logs**: token usage, cost per successful pipeline, shadow vs applied `shipwright route` decisions
