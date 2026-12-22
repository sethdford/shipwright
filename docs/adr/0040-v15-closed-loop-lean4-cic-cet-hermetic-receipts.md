# ADR-0040: Shipwright v15.0 — Closed-Loop Lean 4 ↔ Rust CIC Bridge, Intel CET/Hermetic Sandbox & Signed WOTS-SHA256-w16 Machine ProofReceipts

Status: accepted
Date: 2026-12-21
Release: v15.0.0

## Context
Shipwright `v14.0.0` (`ADR-0039`) introduced six independent Lean 4 and machine-level verification engines, leaving three remaining gaps between theorem-proving, runtime enforcement, and cryptographic provenance:
1. **Unbridged dual-kernel proofs:** Lean 4.37.1 (`--trust=0`) checked `lean/ShipwrightKernel/*.lean` and `native/dual-kernel-rs --cic-check` checked hand-crafted `lean4export` fixtures, rather than feeding real compiled Lean 4 kernel ASTs directly into the independent Rust CIC verifier.
2. **Hardware CFI & OS resource/namespace boundaries:** `binary-verifier-rs` checked PIE, RELRO, NX, W^X, and trap opcodes without auditing hardware Intel CET (`PT_GNU_PROPERTY` `IBT`/`SHSTK`, `endbr64` landing pads, ROP density), and `sandbox-rs` installed `seccomp-bpf` without enforcing POSIX `setrlimit` (`RLIMIT_CORE=0`, `NOFILE`, `FSIZE`) or unprivileged Linux namespace isolation (`unshare(CLONE_NEWUSER | CLONE_NEWNET)`), nor was `sandbox-rs` wired into live agent execution or PCC gate verification.
3. **Unattested machine-level verdicts:** running Lean 4, Rust CIC, `QF_BV` + LRAT, ELF64, hermetic `seccomp-bpf`, and native Rust TCB produced separate JSON outputs without a single offline-verifiable post-quantum cryptographic receipt binding all live digests together.

## Decision
Close the end-to-end machine-verification loop across CI, live runtime, and three `v15.0` pillars:

1. **CI & Live Runtime Integration (`#9137`, `#9138`):**
   - `.github/workflows/ts-check.yml` and `.github/workflows/release.yml` install Lean 4.37.1 (tarball, zero `curl | sh`) and compile + ELF64-audit + checksum all four zero-crate Rust TCB binaries (`dual-kernel-rs`, `binary-verifier-rs`, `sandbox-rs`, `tcb-kernel-rs`).
   - `SHIPWRIGHT_SANDBOX_BACKEND=seccomp` wraps live agent execution inside `sandbox-rs --exec -- env -i ...` with live `--self-test` preflight verification (`src/adapters/agent/sandbox-policy.ts`, `build-agent-runner.ts`). *Corrected 2026-12-22: this never reached `loop` or `pipeline`, and it blocks the model API. See the amendment to ADR-0006.*
   - `shipwright pcc verify --machine-tcb` appends a 9th gate (`G9_MACHINE_TCB`, keeping `pcc-kernel.ts` strictly `< 250` LOC) backed by live `runProveTcb`, and `shipwright demo` expands to **28 live non-mocked stages**.
2. **Pillar 1 — Closed-Loop Lean 4.37.1 → `ExportCic.lean` → Zero-Crate Rust CIC Bridge (`#9140`):**
   - `lean/ShipwrightKernel/CicExportable.lean` defines 9 pure-CIC declarations (8 constructive TCB theorems + 1 universe-polymorphic `#DEF` exercising `Sort u/v/w`, ζ `let`, and δ-reduction) compiled under `lean --trust=0`.
   - `lean/ShipwrightKernel/ExportCic.lean` walks the real compiled `Lean.Environment` kernel AST, emits a `lean4export` v3.0 wire stream, and `shipwright prove dual-kernel --lean4-bridge` independently re-typechecks every declaration in `native/dual-kernel-rs --cic-check` (tampering any proof term fails closed with exit `1`).
3. **Pillar 2 — ELF64 Hardware Intel CET (`IBT`/`SHSTK`) & Hermetic Linux Namespace/RLimit Sandbox (`#9141`):**
   - `native/binary-verifier-rs` parses ELF64 `PT_GNU_PROPERTY` (`NT_GNU_PROPERTY_TYPE_0`, `GNU_PROPERTY_X86_FEATURE_1_AND`) for hardware Intel CET `IBT` & `SHSTK`, counts `endbr64` landing pads and `ropGadgetDensityPerKb`, and enforces `--require-cet`.
   - `native/sandbox-rs --hermetic` (`shipwright guard sandbox --hermetic`) applies POSIX `setrlimit` (`RLIMIT_CORE=0`, `RLIMIT_NOFILE<=1024`, `RLIMIT_FSIZE<=256MiB`) and unprivileged `unshare(CLONE_NEWUSER | CLONE_NEWNET)` prior to locking `PR_SET_NO_NEW_PRIVS` + 46-instruction `seccomp-bpf`.
4. **Pillar 3 — Post-Quantum `WOTS-SHA256-w16` 67-Chain Signed Machine ProofReceipts (`#9142`):**
   - `src/contexts/quality/domain/machine-receipt.ts` (pure F1 FIPS 180-4 SHA-256 + 67-chain `WOTS-SHA256-w16`) and `shipwright prove attest [--out <file>] [--verify <file>] [--json]` execute all live v15 engines and bind commit SHA, Lean 4 theorem count, Lean 4 → Rust CIC export SHA-256, `QF_BV` + 28-step LRAT count, ELF64 Merkle root, hermetic `rlimit` + Z3 `seccomp-bpf` proof, and native Rust TCB SHA-256 into an offline-verifiable, tamper-evident receipt.

## Consequences
- Dashboard exposes `GET /api/frontier/v15` (`dashboard/services/v15-closed-loop.ts`) and renders live `v13.0–v15.0` cards inside the Frontier Control Plane Studio (`dashboard/src/views/frontier-v15.ts`).
- Every live proof from dependent-type kernel to Linux kernel syscall filter to compiled machine binary is now cryptographically chained and offline-verifiable with zero external Rust crates and zero bash commands.
