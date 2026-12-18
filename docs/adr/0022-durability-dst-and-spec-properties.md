# 0022. Deterministic Simulation Testing for Durability and Spec-to-Property Synthesis

Status: accepted · Date: 2026-12-18

## Context

Distributed lease fencing, crash recovery, and idempotent side effects fail under rare timing interleavings (clock skew, lease expiry during reconnect, duplicate replay) that conventional unit tests rarely hit. Meanwhile, ambiguous issue specifications waste build tokens before code is ever written.

## Decision

1. **`Durability` Deterministic Simulation Testing (DST):** `SqliteDurability` accepts an injectable virtual clock (`now: () => clockMs`) and is verified in CI across **100 deterministic Mulberry32 PRNG seeds × 42 fault-injected operations (4,200 ops)** covering crashes/reopens, clock jumps, stale `FenceToken` writes, duplicate `IdempotencyKey` replays, and `RunJournal` sequence monotonicity (`src/contexts/orchestration/domain/dst-sim.ts`, `src/adapters/durability/durability-dst.test.ts`).
2. **Spec-to-Property Synthesis:** `shipwright spec-check --emit-properties` verifies specifications for contradictions/ambiguity before code generation and synthesizes executable `bun:test` property tests directly from behavioral and numeric bounds (`src/contexts/planning/domain/spec-properties.ts`).

## Consequences

- Any seed failure reproduces deterministically in milliseconds with zero flakiness.
- Spec defects are caught before agent compute is spent, and numeric/behavioral invariants enter the test suite automatically.
