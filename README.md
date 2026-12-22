<p align="center">
  <img src="website/src/assets/logo-dark.svg" alt="Shipwright" width="200">
</p>

<h1 align="center">Shipwright</h1>

<p align="center">
  <strong>The Self-Verifying Autonomous Software Factory</strong><br>
  From GitHub issue or production alert to formally proved, twin-tested, cryptographically signed pull request.
</p>

<p align="center">
  <a href="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml/badge.svg" alt="TypeScript Check"></a>
  <a href="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml/badge.svg" alt="M3 Postgres E2E"></a>
  <img src="https://img.shields.io/badge/version-15.0.0-00d4ff?style=flat-square" alt="v15.0.0">
  <img src="https://img.shields.io/badge/runtime-100%25_Zero--Bash_TypeScript-00d4ff?style=flat-square" alt="100% Zero-Bash TypeScript">
  <img src="https://img.shields.io/badge/TCB-Lean_4.37.1_%E2%86%94_4_Zero--Crate_Rust_Binaries-4ade80?style=flat-square" alt="Lean 4 <-> 4 Zero-Crate Rust Binaries">
  <img src="https://img.shields.io/badge/proofs-25_Lean_4_%2B_Z3_QF__BV_%2B_LRAT_%2B_WOTS--PQ-4ade80?style=flat-square" alt="Lean 4 + Z3 QF_BV + LRAT + WOTS-PQ">
  <img src="https://img.shields.io/badge/interop-MCP_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="MCP + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Documentation</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/">v14/v15 Machine-Verified TCB</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v9-post-frontier/">v9.0 Post-Frontier</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v7-zero-human-review/">v7.0 Zero-Human-Review</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick Start</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">AI Docs (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at generating a diff and dumping it on a human reviewer. **Shipwright v15.0** is a **100% Zero-Bash, Closed-Loop Machine-Verified Autonomous Software Factory (`ADR-0001–ADR-0040`)** — uniting **11 Clean Architecture / DDD TypeScript contexts** (`100/100` legacy bash commands retired) with **real Lean 4.37.1 (`--trust=0`) machine-checked TCB proofs**, a **closed-loop Lean 4 → `ExportCic.lean` → zero-crate Rust CIC verifier** (`native/dual-kernel-rs`), **bit-exact Z3 `QF_BV` + 28-step LRAT proofs**, an **ELF64 / x86-64 Intel CET (`IBT`/`SHSTK`) machine-code verifier** (`native/binary-verifier-rs`), a **Z3-proved hermetic Linux `rlimit`/namespace `seccomp-bpf` kernel sandbox** (`native/sandbox-rs`, wired live via `SHIPWRIGHT_SANDBOX_BACKEND=seccomp`), a **zero-JS-runtime native Rust TCB kernel** (`native/tcb-kernel-rs`, wired as PCC gate `G9_MACHINE_TCB`), and **offline-verifiable 67-chain post-quantum `WOTS-SHA256-w16` signed Machine ProofReceipts** (`shipwright prove attest`).

```text
Intent / GitHub Issue / OTLP Alert
   │
   ▼
[1. Spec & Formal]   VIR-1 (Z3+Lean 4+TS) · spec probe (Z3 non-triviality + B1–B8) · guard lock (Honesty) · sre causal
   │
   ▼
[2. Hermetic Exec]   sandbox-rs --hermetic (unshare + setrlimit + Z3-proved 46-insn seccomp-bpf) · IFC
   │
   ▼
[3. Dual-Kernel]     Lean 4.37.1 (--trust=0, 25 theorems) → ExportCic → zero-crate Rust CIC · QF_BV + 28-step LRAT
   │
   ▼
[4. Machine TCB]     ELF64 Intel CET (IBT/SHSTK) + W^X + Merkle root · native tcb-kernel-rs (G9_MACHINE_TCB in <250-LOC PCC)
   │
   ▼
[5. PQ Attest]       shipwright prove attest → 67-chain WOTS-SHA256-w16 Machine ProofReceipt · GET /api/frontier/v15
```

> **Try it in 10 seconds (zero API keys):** run `shipwright demo` for all **28 live non-mocked stages**, or `shipwright prove attest --json` to execute Lean 4, Rust CIC, `QF_BV` + LRAT, ELF64, hermetic `seccomp-bpf`, and native Rust TCB into a live offline-verifiable `WOTS-SHA256-w16` receipt.
> **Live Control Plane:** inspect `GET /api/frontier/v15`, `/v14`, `/v13`, and `/v12`–`/v7` on the Control Plane Studio dashboard (`ADR-0038–ADR-0040`).
> **Dogfooded in production:** Shipwright builds itself on this repository. Label an issue `shipwright` and watch the [live autonomous pipeline](https://github.com/sethdford/shipwright/actions/workflows/shipwright-pipeline.yml) execute end-to-end.

---

## 60-Second Quick Start

### Prerequisites

- **[Bun](https://bun.sh) 1.2.19+** (primary runtime)
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)** (`claude`) & **[GitHub CLI](https://cli.github.com)** (`gh`, authenticated)
- **Optional (full machine-level TCB):** `lean` 4.37.1 (`--trust=0` proofs & CIC bridge), `rustc`/`cargo` (4 zero-crate Rust TCB binaries), `z3` (live SMT `QF_LIA`/`QF_LRA`/`QF_BV` proofs), PostgreSQL 16 (M3 multi-machine durability)

### Install & Run

```bash
# Install globally (Bun or npm)
bun add -g shipwright-cli
# or: npm install -g shipwright-cli

# Run the 28-stage zero-API-key live machine-verified showcase
shipwright demo

# Sign & offline-verify a 67-chain WOTS-SHA256-w16 Machine ProofReceipt
shipwright prove attest --json

# Initialize Shipwright and launch the Control Plane Studio dashboard (http://127.0.0.1:8767)
shipwright init
shipwright dashboard start
```

---

## What's Inside Shipwright v15.0

Built as a **100% Zero-Bash TypeScript-on-Bun modular monolith + 4 zero-crate Rust TCB binaries + Lean 4.37.1 kernel** across **11 Clean Architecture / DDD bounded contexts** (`100/100` bash commands retired, `0` remaining bash command LOC, `0` baselined AST findings across `F1–F12` enforced fitness rules):

| Capability | Commands / Endpoints | What It Guarantees |
| --- | --- | --- |
| **v15.0 Closed-Loop Lean 4 ↔ Rust CIC, CET/Hermetic & PQ Receipts** | `shipwright prove dual-kernel --lean4-bridge`, `shipwright prove binary --require-cet`, `shipwright guard sandbox --hermetic`, `shipwright prove attest [--verify <file>]`, `GET /api/frontier/v15` | Compiles real `CicExportable.lean` (`--trust=0`) → exports `Lean.Environment` AST via `ExportCic.lean` → independently re-typechecks all 9 decls / 8 theorems in zero-crate Rust CIC; audits ELF64 hardware Intel CET (`IBT`/`SHSTK`) + `endbr64`/ROP density; enforces POSIX `setrlimit` (`RLIMIT_CORE=0`) + Linux `unshare(CLONE_NEWUSER\|CLONE_NEWNET)` + `seccomp-bpf`; binds all live digests into a 67-chain `WOTS-SHA256-w16` receipt ([ADR-0040](docs/adr/0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)) |
| **v14.0 Lean 4 Machine-Checked TCB & Native Rust Verification** | `shipwright prove lean`, `shipwright prove bitvec`, `shipwright prove binary`, `shipwright guard sandbox`, `shipwright prove tcb`, `shipwright pcc verify --machine-tcb`, `GET /api/frontier/v14` | `25/25` zero-`sorry` Lean 4.37.1 (`--trust=0`) TCB theorems (`FenceToken`, `IfcLattice`, `DroTailCvar`, `LratSoundness`), full Rust CIC kernel (`15/15` + `27/27`), live Z3 `QF_BV` + 28-step LRAT, Program-Header-authoritative ELF64 audit, Z3-proved 46-insn `seccomp-bpf` sandbox (`SHIPWRIGHT_SANDBOX_BACKEND=seccomp`), and zero-JS native Rust TCB (`G9_MACHINE_TCB`) hardened against 17 red-team findings ([ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **v13.0 AI-Research Verified Autonomy** | `shipwright guard lock`, `shipwright eval mutate-gates`, `shipwright spec probe\|repair`, `shipwright eval probes`, `shipwright canary dro`, `GET /api/frontier/v13` | Pre-execution SHA-256 Honesty Spec Lock (`L1/L5/L6`), 10-fault live Gate Mutation Harness (`100%` kill / `0%` FPR), live Z3 `#probe` non-triviality + `B1–B8` unseen-session claim gate, De Bruijn AST canonicalizer + `invariant_probes`, AutoSpec-Fix CEGAR repair, and exact Wasserstein-1 DRO TailCVaR with Z3 `QF_LRA` continuous drift certification ([ADR-0038](docs/adr/0038-v13-ai-research-verified-autonomy.md)) |
| **v12.0 Proof-Carrying Causal Singularity** | `shipwright spec vir\|challenge`, `shipwright guard ifc\|envelope`, `shipwright sre causal`, `shipwright merge-train crdt`, `shipwright route topology`, `shipwright replay effect`, `GET /api/frontier/v12` | Unified Verification IR (`VIR-1` → Z3 + Lean 4 `by omega` + TS guards + Contrapuntal), Purpose-Compiled IFC non-interference, pre-flight Assurance Envelopes, Causely OTLP↔AST RCA, AST-CRDTs, Algebraic Effect-Kernel offline replay, anti-homogenization topology selection, and Ouroboros bounded evolution ([ADR-0037](docs/adr/0037-proof-carrying-causal-singularity-v12.md)) |
| **v7–v11 Zero-Human-Review, `<250`-LOC PCC & Post-Frontier** | `shipwright pcc verify`, `shipwright fuzz`, `shipwright harness`, `shipwright guard synthesize`, `shipwright campaign`, `GET /api/frontier/v7..v9` | `<250`-LOC 9-gate PCC merge kernel (`PCC-001` Z3 bypass-free + `G9_MACHINE_TCB`), 10-CVE PatchGuard, SWE-Fuzz, HarnessTax pruner, ExpGraph, TAP reference monitor, CVDP verifier auditor, workflow crystallizer, and `hybrid_pq_v1` receipts ([ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)–[ADR-0036](docs/adr/0036-shipwright-v11-self-compiling-verifier-audited-factory.md)) |
| **Autonomous SRE, Fleet & Control Plane** | `shipwright daemon`, `shipwright pipeline`, `shipwright mcp-server`, `shipwright a2a`, `shipwright dashboard`, `GET /api/frontier/summary` | M1 SQLite / M3 PostgreSQL 16 fenced durability, event-driven GitHub webhook intake, OTLP/HTTP canary rollback, native MCP JSON-RPC 2.0 (21 DDD tools) + streaming A2A v1.0, and live Control Plane Studio (`v5.0–v15.0`) with HITL & SSE traces ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md), [ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md), [ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)) |

---

## Essential Commands

Run `shipwright --help`, run `shipwright demo` for an instant **28-stage** live proof, or see the [generated CLI reference](docs/reference/cli.md).

| Category | Key Commands |
| --- | --- |
| **v15.0 Closed-Loop Machine TCB** | `shipwright demo` (28 stages) · `shipwright prove dual-kernel --lean4-bridge` · `shipwright prove binary --require-cet` · `shipwright guard sandbox --hermetic` · `shipwright prove attest [--verify <file>]` |
| **v14.0 Lean 4 & Native TCB** | `shipwright prove lean` · `shipwright prove bitvec` · `shipwright prove binary` · `shipwright guard sandbox` · `shipwright prove tcb` · `shipwright pcc verify --machine-tcb` |
| **v13.0 AI-Research Autonomy** | `shipwright guard lock` · `shipwright eval mutate-gates` · `shipwright spec probe\|repair` · `shipwright eval probes` · `shipwright canary dro` |
| **Delivery & Zero-Review** | `shipwright pipeline start --issue <N>` · `shipwright loop "<goal>"` · `shipwright spec vir\|challenge` · `shipwright guard ifc\|envelope` · `shipwright pcc verify` · `shipwright merge-train crdt` |
| **Fleet & Interop** | `shipwright capabilities [--domain <ctx>] [--mcp] [--json]` · `shipwright mcp-server` · `shipwright a2a discover\|stream` · `shipwright daemon start\|metrics` · `shipwright dashboard start\|stop\|status` |

---

## Architecture (Clean DDD + Zero-Crate Rust TCB + Lean 4)

Shipwright enforces Clean Architecture boundaries at CI time via `bun run arch` (`F1–F12`, zero dependency violations, zero baselined debt):

```text
lean/ShipwrightKernel/      # Real Lean 4.37.1 (--trust=0) TCB proofs (25 theorems) + CicExportable.lean + ExportCic.lean
native/                     # 4 zero-external-crate Rust TCB binaries (compile offline in <3s):
├── dual-kernel-rs/         # Full dependent-type CIC kernel verifier + LRAT UNSAT + lean4export v3.0
├── binary-verifier-rs/     # ELF64 Program-Header audit + Intel CET (IBT/SHSTK) + endbr64/ROP + Merkle root
├── sandbox-rs/             # Hermetic setrlimit + unshare(USER|NET) + Z3-proved 46-insn seccomp-bpf + Landlock
└── tcb-kernel-rs/          # Zero-JS native Rust TCB mirroring all 4 Lean 4 modules + bit-exact self-attestation
src/
├── contexts/               # 11 isolated DDD bounded contexts (imported only via index.ts)
├── adapters/               # Only layer allowed to touch I/O, processes, SQLite/Postgres, HTTP, git, Claude SDK
├── shared/kernel/          # Result<T, E>, shared ports, durability contracts (WorkQueue, RunJournal, Signals, SideEffects)
└── cli/                    # Thin command wiring (100% Zero-Bash)
dashboard/                  # Control Plane Studio UI (v5.0–v15.0) + modular route handlers + /api/frontier/v5..v15
```

**Three deployment modes from one codebase ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md)):**
- **M1 Local** — embedded SQLite (`$SHIPWRIGHT_STATE_DIR/durability.db`), zero external infrastructure.
- **M2 Server** — long-running `shipwright daemon` + Control Plane Studio dashboard (`RBAC` + GitHub OAuth).
- **M3 Multi-Machine** — shared PostgreSQL 16 durability (`SHIPWRIGHT_DATABASE_URL`) with fenced leases across worker pools.

---

## What's New in v15.0.0

- **Closed-Loop Lean 4.37.1 → Rust CIC Verification (`#9140`)** — `shipwright prove dual-kernel --lean4-bridge` compiles `CicExportable.lean` (`--trust=0`), extracts its real `Lean.Environment` kernel AST via `ExportCic.lean`, and independently re-typechecks all 9 declarations / 8 theorems in `dual-kernel-rs --cic-check` (tampering any proof term fails closed).
- **Hardware Intel CET (`IBT`/`SHSTK`) & Hermetic Linux `rlimit`/Namespace `seccomp-bpf` (`#9141`, `#9138`)** — `binary-verifier-rs --require-cet` audits ELF64 `PT_GNU_PROPERTY` `IBT`/`SHSTK` + `endbr64`/ROP density; `sandbox-rs --hermetic` enforces `RLIMIT_CORE=0`/`NOFILE`/`FSIZE` + `unshare(CLONE_NEWUSER|CLONE_NEWNET)` prior to `seccomp-bpf`; live agent runs are sandboxed with `SHIPWRIGHT_SANDBOX_BACKEND=srt`, because `sandbox-rs` blocks the model API too.
- **Post-Quantum `WOTS-SHA256-w16` Signed Machine ProofReceipts (`#9142`)** — `shipwright prove attest [--verify <file>]` binds all live v15 verification digests into an offline-verifiable 67-chain receipt surfaced at `GET /api/frontier/v15` and the refreshed `v5.0–v15.0` Dashboard Control Plane Studio.
- **Live PCC `G9_MACHINE_TCB` Gate, 28-Stage Demo & Hardened CI/Release (`#9137`, `#9138`)** — `shipwright pcc verify --machine-tcb` appends native TCB verification as Gate 9 (kernel stays `< 250` LOC), `shipwright demo` executes 28 live non-mocked stages, and GitHub CI/Releases compile, audit, and checksum all four Rust TCB binaries alongside Lean 4.37.1.

See [CHANGELOG.md](CHANGELOG.md) for full release notes and [docs/UPGRADING.md](docs/UPGRADING.md) for migration steps.

---

## Development & Verification

```bash
bun install
bun run check:fast   # Fast feedback (~15s): typecheck, arch, core unit tests
bun run check        # Full CI verification: typecheck, lint, arch (F1-F12), test:ts, dashboard:test, docs:check, port:check, parity
shipwright demo      # 28-stage live non-mocked verification showcase
shipwright prove attest --json  # Live Lean 4 + Rust CIC + QF_BV/LRAT + ELF64 + Hermetic seccomp + WOTS-PQ receipt
```

---

## Documentation

- **Website & Guides:** [sethdford.github.io/shipwright](https://sethdford.github.io/shipwright/) · [v14/v15 Machine-Verified TCB Guide](https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/) · [v9.0 Post-Frontier Guide](https://sethdford.github.io/shipwright/guides/v9-post-frontier/) · [v7.0 Zero-Human-Review Guide](https://sethdford.github.io/shipwright/guides/v7-zero-human-review/) · [`llms.txt`](https://sethdford.github.io/shipwright/llms.txt)
- **Architecture & Decisions:** [`docs/architecture.md`](docs/architecture.md) · [`docs/adr/README.md`](docs/adr/README.md) (`ADR-0001` to `ADR-0040`)
- **CLI & Env Switches:** [`docs/reference/cli.md`](docs/reference/cli.md) · [`docs/reference/switches.md`](docs/reference/switches.md)
- **Operations & Security:** [`docs/safety-runbook.md`](docs/safety-runbook.md) · [`docs/dashboard-exposure.md`](docs/dashboard-exposure.md) · [`SECURITY.md`](SECURITY.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)

## License

MIT — see [LICENSE](LICENSE).
