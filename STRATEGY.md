# Shipwright Strategy

> Living document. Read by the strategic intelligence agent to guide autonomous product development.
> Last human review: 2026-12-19 (Shipwright v7.0.0 Zero-Human-Code-Review)

## Vision

Make proof-carrying autonomous software delivery accessible to every developer. Shipwright is the definitive **Zero-Human-Code-Review, Proof-Carrying Autonomous Software Factory** for Claude Code agent teams — turning natural-language intent, GitHub issues, and production alerts into Z3-verified, SatisFix-traced, shadow-replayed, `<250`-LOC PCC-approved, and progressively rolled-out changes inside verifiable trust boundaries.

## Mission

Build a system that improves **only through measured evidence** — where every pipeline run is gated by fail-closed safety controls, pre-execution action verifiers, patch-only trust boundaries, auto-synthesized neuro-symbolic formal proofs, a self-verified `<250`-LOC merge kernel, and paired evaluations rather than unmeasured heuristics.

## Current State (Shipped in v5.0–v7.0 — Do NOT Re-File These)

- **100/100 TypeScript DDD modular monolith (`100/100` bash commands ported, `71/71` parity-green, `29` legacy bash scripts deleted, `0` bash commands remaining, `48` TS-native commands = `119` registered CLI commands, `0` baselined AST findings across all 26/26 hard-error rules, `0` Biome diagnostics)**: Strict TypeScript on Bun (`src/`) organized into 11 Clean Architecture bounded contexts (`delivery`, `governance`, `integrations`, `intelligence`, `learning`, `observability`, `orchestration`, `planning`, `platform`, `quality`, `teams`) with executable architecture fitness rules (F1–F12) and `scripts/sw` routing 100% of commands to `run_ts` (ADR-0001..0004, ADR-0008).
- **v7.0 Zero-Human-Code-Review, Proof-Carrying Autonomous Software Factory (ADR-0031, PRs #9009–#9011)**:
  - **Pillar 1 — Intent-to-Formal-Spec Z3 Compiler** (`shipwright spec compile|check`): compiles Markdown requirements into `REQ-NNN` atoms, emits SMT-LIB2 with `:produce-unsat-cores true`, and proves satisfiability or emits minimal contradicting `REQ-NNN` cores via live Z3.
  - **Pillar 2 — SatisFix 100% Requirement Traceability Gate** (`shipwright satisfix verify`): enforces 100% `REQ-NNN` binding to passing proof artifacts and scans diffs for satisficing shortcuts.
  - **Pillar 3 — Spec-First Review-by-Exception Policy** (`shipwright exception check`): classifies diffs into `implementation`, `specification`, `verification_kernel`, and `irreversible_side_effect`, authorizing `zero_human_review` for pure implementation changes.
  - **Pillar 4 — Differential Production-Traffic Shadow Twin & Invariant Miner** (`shipwright shadow mine|replay|compare`): mines endpoint status/schema/p99 invariants and proves zero unintended behavioral drift via F5 `FetchShadowHttpAdapter`.
  - **Pillar 5 — Self-Verified `<250`-LOC PCC Merge Kernel** (`shipwright pcc init|verify` + Z3 `PCC-001`): `246`-LOC zero-dependency TCB enforcing all 8 proof gates (`G1_FORMAL_SPEC`–`G8_SIGNED_RECEIPT`), mathematically proved bypass-free by live Z3 theorem `PCC-001` (`6/6` proved).
  - **Pillar 6 — Progressive Canary Controller, `/api/frontier/v7` & 10-Stage `shipwright demo`** (`shipwright canary evaluate`, `shipwright demo`): advances `1% → 10% → 50% → 100%`, compiles SLO breaches into permanent `@smt-invariant`s, and proves all 10 stages locally in ~7s with zero API keys.
- **Event-Driven GitHub Webhooks (`#8825`), Playwright WCAG 2.1 AA / Reflow / Budget CI Gate (`#8704`) & Multi-Channel Release Distribution**: HMAC-SHA256 `POST /api/webhook/github` → durable `WorkQueue`, headless Chromium accessibility/reflow/budget CI, clean-room `bun run pack:verify`, GitHub Packages (`@sethdford/shipwright-cli`), standalone native Linux/macOS binaries, and Homebrew tarballs.
- **Durable, fenced state (M1 SQLite + M3 PostgreSQL 16)**: `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with `FenceToken` + `IdempotencyKey` verified by contract tests, DST, and live Postgres 16 CI (`src/adapters/durability/sqlite/` & `postgres/`, ADR-0005, ADR-0026).
- **Fail-closed safety controls**: `shipwright gates`, `breaker`, `budget`, `intake`, and `pause`/`resume` gate every dispatch in both daemon and CI workflows (ADR-0007).
- **v5.0–v6.0 Formal Proofs, Autonomy & Safeguards (ADR-0027..0030)**: `shipwright prove` (`6/6` live Z3 theorems + optional Anthropic Rattle/AnTT JSON-IPC bridge + SpecGuard anti-vacuity/Spec-Lock + PatchGuard 10-CVE), `shipwright sre`, `shipwright lead`, `shipwright immune`, `shipwright merge-train`, MGM cross-lineage evolution + BH-FDR + `-35` slashing, ephemeral HTTP chaos twins, RefineAct + BFT-SpecGuard, DecisionDiff, JADE-1 Claim DAG, Kill-First BOED, Dim-Factory escalation, grounded 4-agent SAGE self-play, and `μ > λ` queue stability.
- **Control Plane Studio Dashboard & Modular Route Layer**: Operator views, 14 modular `dashboard/routes/*.ts` handlers, `/api/frontier/v7` & `/api/frontier/v6`, interactive HITL + SSE trace streaming, A2A v1.0 task server, native Shipwright MCP JSON-RPC 2.0 server, and M3 Postgres reader (`dashboard/server.ts` reduced `4,621 → 2,176` LOC).

## Strategic Priorities (Post-v7.0)

### P0: Retire Legacy Bash Scripts (`parity-green` → `bash-deleted`)

All `100/100` CLI commands now execute in TypeScript (`scripts/sw` → `run_ts`). Next phase: migrate remaining internal bash library callers to TypeScript ports and cleanly delete superseded `scripts/sw-*.sh` files once no test or helper references them.

### P1: Finish Decomposing `dashboard/server.ts` (`2,176` → `< 600` LOC)

`dashboard/server.ts` is down from `4,621 → 2,176` LOC and `routeRequest` from `2,436 → 411` LOC via 14 modular `dashboard/routes/*.ts` handlers. Remaining work: extract data-loading & WebSocket bootstrap helpers into `dashboard/services/` until `dashboard/server.ts` is a thin entry point (< 600 LOC).

### P2: Live Pipeline Auto-Assembly of PCC Bundles & Persistent Telemetry

- Automatically emit and verify full 8-gate PCC bundles (`~/.shipwright/pcc-latest.json`) and shadow-replay summaries (`~/.shipwright/shadow-latest.json`) during `shipwright pipeline` runs so zero-human-review auto-merge runs end-to-end on real GitHub PRs
- Wire `evaluateScopedBlastRadius` (`#8993`), `enforceReviewerDecorrelation` (`#8994`), and `isolateUntrustedInput` (`#8995`) into every remaining CLI/pipeline adapter call site

### P3: Neuro-Symbolic & Rattle Formal Verification Expansion

- Expand `spec/rattle/shipwright_invariants/` to mirror `BREAKER-001`, `F10-001`, and `PCC-001` alongside speculative merge-train safety
- Expand paired holdout evaluation corpora (`shipwright eval` / `bench`) and promote `shipwright route` policies only on paired-ratchet wins

### P4: Distribution, Release Hygiene & Live Self-Hosting

- Keep GitHub Packages (`@sethdford/shipwright-cli`), npm (`shipwright-cli` once `NPM_PUBLISH_ENABLED=true`), Homebrew tap (`sethdford/homebrew-shipwright`), GitHub Releases native binaries, Starlight docs, and `llms.txt` cleanly published and synchronized
- Keep live GitHub Actions self-hosting (`Shipwright Dispatch`, `Shipwright Label Dispatch`, `Shipwright Pipeline`, `Shipwright Strategic Intelligence`, `M3 Postgres Durability E2E` with live Z3, parallelized `TypeScript check`, `Website Check` with Playwright WCAG/budget) green and fast

## Technical Principles

1. **TypeScript on Bun, Clean DDD** — all 143 commands live in `src/` behind Clean Architecture boundaries (`F1–F12`, 0 Biome diagnostics)
2. **Fail-closed trust boundaries** — agents never hold GitHub tokens or permission bypasses (F9); agent output crosses into the trusted checkout only as a judged patch (ADR-0011) gated by the `<250`-LOC PCC kernel (ADR-0031)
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
