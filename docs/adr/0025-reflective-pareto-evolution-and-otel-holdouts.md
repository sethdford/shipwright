# 0025. Reflective Pareto Harness Evolution and Closed-Loop OTel Holdout Compilation

Status: accepted · Date: 2026-12-18

## Context

Single-metric prompt tuning can silently trade cost for quality or introduce regressions on edge cases, while production incidents often fail to become permanent regression holdouts.

## Decision

1. **Reflective Pareto Evolution (`shipwright evolve-harness`):** Harness variants are scored across `(passRatePct ↑, avgMutationKillPct ↑, costPerMergedPrUsd ↓)` to compute the non-dominated **Pareto Frontier**. Promoting a candidate requires an **exact one-sided binomial paired sign-test** (`p <= 0.05`) with a zero-regression guard (`src/contexts/learning/domain/harness-evolve.ts`). A **Temporal Code-Failure Graph** tracks hot files/symbols and recommends deterministic skill compilation for recurring (`>= 3×`) failure clusters (`src/contexts/learning/domain/failure-graph.ts`).
2. **Closed-Loop OTel Holdout Compiler (`shipwright otel-compile`):** Production OTel/OTLP `resourceSpans` or JSONL error traces are normalized, deduplicated by root-cause fingerprint, and compiled into permanent `HoldoutCase` JSON, executable `bun:test` regression suites (`--emit-tests`), and SLO circuit-breaker/rollback verdicts (`--fail-on-rollback`) (`src/contexts/observability/domain/otel-holdout.ts`).

## Consequences

- Harness changes can only promote with statistically proven gains and zero regressions.
- Every production failure automatically hardens Shipwright's hidden holdout suite against future agent regressions.
