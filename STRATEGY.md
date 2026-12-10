# Shipwright Strategy

> Living document. Read by the strategic intelligence agent to guide autonomous product development.
> Last human review: 2026-12-10

## Vision

Make autonomous software delivery accessible to every developer. Shipwright is the definitive orchestration layer for Claude Code agent teams — turning GitHub issues into shipped, tested, reviewed pull requests inside verifiable trust boundaries.

## Mission

Build a system that improves **only through measured evidence** — where every pipeline run is gated by fail-closed safety controls, patch-only trust boundaries, and paired evaluations rather than unmeasured heuristics.

## Current State (What We Have)

- **TypeScript modular monolith (in migration from bash)**: Strict TypeScript on Bun (`src/`) with executable architecture fitness rules (F1–F12) and strangler routing via `scripts/sw` and `docs/plans/port/progress.json` (ADR-0001..0004, ADR-0008)
- **Fail-closed safety controls**: `shipwright gates`, `breaker`, `budget`, `intake`, and `pause`/`resume` gate every dispatch in both daemon and CI workflows (ADR-0007)
- **Trust boundaries & quality primitives**: Patch handoff (`scripts/lib/patch-handoff.sh`, ADR-0011), spec-first acceptance tests (`shipwright acceptance`, ADR-0015), learned merge verifier with code-survival labels (`shipwright verify`, ADR-0012, ADR-0018), build-stage tournaments (`shipwright tournament`), run-the-app proof (`shipwright proof`, ADR-0019), and PR steward (`shipwright steward`, ADR-0017)
- **Intelligence & governance**: Adaptive compute router (`shipwright route`, ADR-0014), repository world model + MCP server (`shipwright repomodel`, ADR-0016), base-commit governance pack & lessons loop (`shipwright governance`, ADR-0010), failure classification (`shipwright failure`, ADR-0009), delivery scorecard, eval ratchet, and head-to-head benchmark (`scorecard`, `eval`, `bench`, ADR-0013)
- **Cached run environments**: Declarative `.shipwright/env.json` recipes with copy-on-write hydration (`shipwright env`, ADR-0020)
- **Legacy bash core (still migrating)**: `pipeline`, `loop`, `daemon`, `worktree`, `fleet`, observability (`status`, `dora`, `vitals`, `logs`), and WebSocket dashboard (`dashboard/`)

## Strategic Priorities

### P0: Trust Boundaries, Reliability & Durability

Every failure or bypass that breaks isolation or wastes retries undermines autonomous delivery.

- Close remaining trust-boundary gaps (agent-writable control files, bench/grader isolation, sandboxed execution per ADR-0006)
- Implement SQLite and Postgres durability adapters (`WorkQueue`, `RunJournal`, `Signals`, `SideEffects`, `FenceToken`, ADR-0005) and retire ad-hoc JSON/JSONL state files
- Consolidate duplicate bash subsystems (single TS model router via `shipwright route`, single TS failure classifier via `shipwright failure`, remove unmeasured RL/policy injections)
- Keep local and CI test suites 100% hermetic and weekly live E2E green

### P1: Core Strangler Migration (`scripts/` → `src/`)

Replace the bash execution core command by command with parity-verified TypeScript.

- Port Wave 1 core delivery and orchestration (`worktree`, `loop`, `pipeline` on pure `decide()`, `daemon` on `WorkQueue`)
- Port Wave 2 multi-machine workers and integrations with fenced, idempotent GitHub writes (F10)
- Port Wave 3 observability commands and a journal-backed dashboard server
- Burn down ratcheted architecture findings in `tools/arch/findings-baseline.json` to zero

### P2: Evidence-Gated Learning & Evaluation

Every policy, prompt, or model-routing change must earn its keep on paired benchmarks.

- Maintain calibrated merge-verifier and survival-labeled critic models (ADR-0012, ADR-0018)
- Expand holdout evaluation corpora and paired `shipwright eval` / `shipwright bench` runs (ADR-0013)
- Promote adaptive compute routing (`shipwright route`) from shadow mode only where the paired ratchet wins (ADR-0014)
- Curate base-commit repository lessons through the `shipwright governance` mine/trial/promote loop (ADR-0010)

### P3: Operator UX & Observability

Make autonomous delivery legible, controllable, and safe to supervise.

- Complete the operator dashboard shell and views (Triage, Runs + Evidence, Agents, Safety, Cost & DORA) over the durable run journal
- Emit end-to-end cost and OpenTelemetry traces per run and stage
- Keep `shipwright env` setup fast and reliable across macOS and Linux CI

### P4: Distribution & Community

- Maintain clean, reproducible npm and Homebrew releases
- Keep docs, CLI reference (`docs/reference/cli.md`), ADR index (`docs/adr/README.md`), and switches reference synchronized automatically in CI

## Technical Principles

1. **TypeScript on Bun, strangler migration** — new capabilities land in `src/` behind Clean Architecture boundaries; legacy bash stays Bash 3.2 compatible until ported and deleted
2. **Fail-closed trust boundaries** — agents never hold GitHub tokens or permission bypasses (F9); agent output crosses into the trusted checkout only as a judged patch (ADR-0011)
3. **Executable fitness functions** — architecture, safety, and documentation invariants are enforced by `bun run check` and ratcheted, never suppressed (ADR-0008)
4. **Durable, fenced state** — run state moves to `WorkQueue`, `RunJournal`, `Signals`, and `SideEffects` with lease fence tokens and idempotency keys (ADR-0005, F10)
5. **Measured adaptation only** — every adaptive decision logs its inputs and ships only after winning a paired ratchet (ADR-0009, ADR-0014)
6. **Hermetic tests** — every test uses isolated environments (`createTestEnv()` / `sw_test_isolate`), never touching real `$HOME`, `~/.gitconfig`, or tmux

## What We're NOT Building

- GUI desktop application (CLI-first, web dashboard for monitoring)
- Non-Claude AI integration (Claude Code via `AgentRunner` is the execution engine)
- Enterprise SaaS platform (open source, self-hosted)
- General CI/CD replacement (orchestration layer, not a build system)

## Feedback Signals

The strategic agent should consider these data sources:

- **Delivery scorecard & eval ratchet**: `shipwright scorecard`, `shipwright eval`, `shipwright bench`
- **Pipeline events & DORA metrics**: success/failure rates, stage durations, failure classes, lead time, MTTR
- **Architecture & port progress**: `bun run port:check`, `tools/arch/findings-baseline.json`, `docs/plans/port/progress.json`
- **Open issues & audit findings**: active P1/P2 bugs, failing CI/E2E runs, recurring failure patterns
- **Cost & routing logs**: token usage, cost per successful pipeline, shadow vs applied `shipwright route` decisions
