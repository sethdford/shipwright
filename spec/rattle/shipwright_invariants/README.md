# Shipwright Core Safety Invariants in Anthropic Rattle

This directory mirrors Shipwright's three core safety theorems (`fenced_write`,
`budget_within_cap`, `trust_tier_auto_merge_allowed`) in Anthropic's dependently typed
[Rattle](https://github.com/anthropics/rattle) language alongside the cross-platform
Z3 SMT-LIB2 proofs in `src/contexts/quality/domain/formal-prover.ts`.

## Verification commands

Static contract extraction & proof-cheat diff audit (runs on macOS & Linux):

```sh
shipwright prove --backend rattle --file spec/rattle/shipwright_invariants/src/lib.rt --contracts-only --json
```

Full AnTT proof verification (requires x86-64 Linux + bootstrapped `anthropics/rattle` + Bazelisk):

```sh
shipwright prove --backend rattle \
  --file spec/rattle/shipwright_invariants/src/lib.rt \
  --target //spec/rattle/shipwright_invariants:shipwright_invariants
```

## TypeScript integration

Compiled Rattle binaries are invoked from Bun/TypeScript via the process-isolated JSON-IPC
sidecar adapter in `src/adapters/quality/rattle-bridge.ts`, falling back to pure TypeScript + Z3
on macOS ARM64 or when the optional Rattle binary is absent.
