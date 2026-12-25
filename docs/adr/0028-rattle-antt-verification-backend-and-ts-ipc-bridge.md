# 0028. Optional Anthropic Rattle/AnTT Verification Backend and TypeScript JSON-IPC Bridge

Status: accepted, partly superseded by [ADR-0070](0070-packs-check-plans-and-carry-none-out.md) · Date: 2026-12-19

> Changed by ADR-0070: The JSON-IPC bridge (decision 3) was never used by a command and is gone; `prove --backend rattle` stays.

## Context

Anthropic published [Rattle](https://github.com/anthropics/rattle) (December 2026), a Rust-like,
dependently typed language paired with the AnTT proof assistant and a formal x86-64/Linux model.
Rattle is explicitly labeled an unaudited research preview restricted to x86-64 Linux and Bazel,
with FFI soundness and JS/TS interop listed as open research questions. Rewriting Shipwright's
portable TypeScript/Bun control plane (ADR-0001) in Rattle or loading it via `bun:ffi` would break
macOS ARM64 support, introduce FFI crash surface, and violate F5 boundaries.

At the same time, Shipwright is an autonomous software factory that should support formally
verified Rattle/AnTT repositories and allow verified x86-64 Linux sidecar binaries without
compromising cross-platform reliability.

## Decision

1. **Keep Z3 SMT-LIB2 as Shipwright's default cross-platform formal solver** (Linux + macOS ARM64)
   while adding **Anthropic Rattle/AnTT as an optional first-class backend** in
   `shipwright prove --backend auto|z3|rattle` (`src/contexts/quality/domain/rattle-prover.ts` and
   `src/contexts/quality/application/prove.ts`).
2. **Enforce Rattle proof-cheating diff integrity**: `auditRattleDiffIntegrity` fails closed
   (exit `2`) if an agent patch adds `proved = False`, `--unproved`, unreviewed `axiom`/`axioms`,
   removes an `ensures` postcondition, or adds new `requires` preconditions to weaken contracts.
3. **Integrate TypeScript and Rattle exclusively via process-isolated JSON-IPC**
   (`src/adapters/quality/rattle-bridge.ts`) over `ProcessRunner` stdin/stdout — never `bun:ffi` —
   with automatic fail-safe fallback to pure TypeScript / Z3 on non-x86-64 Linux or when the
   optional Rattle sidecar binary is absent.
4. **Auto-detect Rattle/Bazel repositories** (`MODULE.bazel` + `BUILD.bazel`) in `shipwright env`
   (`src/contexts/platform/domain/env-detect.ts`) and maintain authentic reference contracts
   mirroring Shipwright's core safety invariants in `spec/rattle/shipwright_invariants/`.

## Consequences

- Shipwright remains 100% portable across Linux and macOS ARM64 on Bun/TypeScript.
- Teams building Rattle/AnTT repositories get structured open-goal feedback, proof-cheating diff
  enforcement, and `ProofReceipt` integration out of the box.
- Compiled x86-64 Linux Rattle verifiers can plug into TypeScript pipelines safely through
  `createRattleIpcBridge` with zero native-addon risk.
