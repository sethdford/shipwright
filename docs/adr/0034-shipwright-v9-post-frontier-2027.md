# 0034. Shipwright v9.0: Post-Late-2026-Frontier Autonomous Factory

Status: accepted · Date: 2026-12-20

## Context

Even after Shipwright v8.0 (`ADR-0033`) closed specification faithfulness, PASAC containment,
selective step verification, SGVR clarity, multi-PR campaigns, and post-quantum receipts, six
post-late-2026 frontier failure modes remained open in production autonomous software factories:

1. **Untested boundary & crash surfaces (`SWE-Fuzz`, arXiv:2612.11350):** Hand-written and LLM unit
   tests miss adversarial boundary inputs, Unicode/integer overflows, and crash-minimized reproducers.
2. **Unmeasured verification bloat (`HarnessTax`, UC Berkeley, Dec 2026):** Adding gates without
   measuring token/latency cost vs. marginal defects caught silently degrades net factory throughput.
3. **Stale & inflating memory (`ExpGraph`, arXiv:2608.00017 & arXiv:2611.03219):** Unbounded lesson
   stores drift after code refactors and inject stale heuristics into agent prompts.
4. **Hand-maintained runtime guards (`arXiv:2612.19882` & `Vero`, arXiv:2608.13522v2):** Policy checks
   written separately from formal specs drift and allow bypasses unless synthesized and proved sound.
5. **Misattributed multi-agent failures & human nagging (`arXiv:2612.22657`, `SWE-Journey` / `ToM-SWE`):**
   Blaming the terminal failing stage updates the wrong scaffold, while repeatedly asking maintainers
   about formatting/ADR taste wastes human attention.
6. **Unsafe performance rewrites (`AlphaEvolve` / `FrontierOR`, arXiv:2611.26171):** Faster algorithm
   candidates that subtly alter edge-case outputs or error semantics must be hard-vetoed before merge.

## Decision

Shipwright v9.0 ships six pure F1 domain engines with F2 CLI / live Z3 / Dashboard integration:

1. **SWE-Fuzz Autonomous Differential Fuzzer**
   (`src/contexts/quality/domain/swe-fuzz.ts`, `shipwright fuzz <run|corpus|self-test>`) — deterministic
   PRNG mutator and delta-minimized crash reproducer synthesizer. (Changed 2026-12-25: `fuzz run` tests a
   function of the project, on its own or against an older commit. It never tracked branch coverage; it takes
   the literals of the code under test as inputs instead.)
2. **HarnessTax Overhead Profiler & Auto-Pruner**
   (`src/contexts/intelligence/domain/harness-tax.ts`, `shipwright harness <audit|prune>`) —
   measures per-gate token/latency overhead against marginal defects caught and recommends/prunes
   negative-ROI verification bloat while preserving non-negotiable safety invariants.
3. **Anti-Inflation Code-Invalidated Portable Experience Graph**
   (`src/contexts/learning/domain/exp-graph.ts`) — binds learned nodes to file SHA-256 hashes,
   auto-invalidates drifted lessons on code changes, decays unused memories, and bounds graph growth.
4. **Machine-Checked Synthesized Runtime Guards**
   (`src/contexts/governance/domain/guard-synthesizer.ts`, `shipwright guard synthesize`) — compiles
   locked JSON policy contracts into standalone TypeScript runtime guard modules accompanied by live
   Z3 QF_LIA soundness proofs (`PROVED_BYPASS_FREE` iff `unsat`).
5. **Counterfactual Multi-Agent Credit Assignment & Maintainer Mental Modeling (`ToM-SWE`)**
   (`src/contexts/observability/domain/counterfactual-blame.ts`) — walks causal ancestor spans to
   assign normalized responsibility summing to `1.0`, routes closed-loop feedback to the true root
   cause, and scores candidate PRs (`0..100`) against learned maintainer taste profiles.
6. **Equivalence-Proved Algorithmic Evolution (`AlphaEvolve`)**
   (`src/contexts/intelligence/domain/algo-evolve.ts`, `GET /api/frontier/v9`) — verifies exact
   differential behavioral equivalence (including value and exception parity), hard-vetoes any
   non-equivalent or memory-regressing candidate, and selects the Pareto-optimal speedup.

## Consequences

- Every engine adheres to strict Clean Architecture / DDD fitness rules (`F1–F12`), zero native
  dependencies in pure F1 domain modules, and full `bun run check` CI verification.
- Operators gain 52 `ts-native` CLI commands (`100/100` legacy bash commands ported) and live
  Post-Frontier telemetry at `GET /api/frontier/v9` and the Dashboard Overview.
