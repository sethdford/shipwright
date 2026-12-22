<p align="center">
  <img src="website/src/assets/logo-dark.svg" alt="Shipwright" width="200">
</p>

<h1 align="center">Shipwright</h1>

<p align="center">
  <strong>The Universal Formally Verified Autonomous Control Plane</strong><br>
  From code &amp; PRs to Ops/AIOps, Data Pipelines, IaC/FinOps, Supply-Chain, DB Migrations &amp; Regulated Compliance — formally proved, F10-fenced, and post-quantum signed.
</p>

<p align="center">
  <a href="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml/badge.svg" alt="TypeScript Check"></a>
  <a href="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml/badge.svg" alt="M3 Postgres E2E"></a>
  <img src="https://img.shields.io/badge/version-18.0.0-00d4ff?style=flat-square" alt="v18.0.0">
  <img src="https://img.shields.io/badge/runtime-100%25_Zero--Bash_TypeScript-00d4ff?style=flat-square" alt="100% Zero-Bash TypeScript">
  <img src="https://img.shields.io/badge/enterprise_packs-6_Verified_Domains_%2B_v18_Autopilot-4ade80?style=flat-square" alt="6 Verified Enterprise Domains + v18 Autopilot">
  <img src="https://img.shields.io/badge/TCB-Lean_4.37.1_%E2%86%94_6_Zero--Crate_Rust_Binaries-4ade80?style=flat-square" alt="Lean 4 <-> 6 Zero-Crate Rust Binaries">
  <img src="https://img.shields.io/badge/interop-36_MCP_Tools_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="36 MCP Tools + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Documentation</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v18-inductive-zk-enclave-autopilot/">v18.0 k-Induction, ZK Circuits &amp; Autopilot</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v17-distributed-zk-runtime-mesh/">v17.0 Distributed BMC, ZK &amp; Mesh</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v16-universal-control-plane/">v16.0 Universal Control Plane (6 Packs)</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/">v14/v15 Machine-Verified TCB</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v7-zero-human-review/">v7.0 Zero-Human-Review</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick Start</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/">What v10 to v15 added</a> ·
  <a href="docs/reference/cli.md">CLI reference</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">AI Docs (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at generating a diff and dumping it on a human reviewer. **Shipwright v18.0** is a **100% Zero-Bash, Universal Formally Verified Autonomous Control Plane (`ADR-0001–ADR-0043`)** — uniting **11 Clean Architecture / DDD TypeScript contexts** (`100/100` legacy bash commands retired), **unbounded Z3 `k`-induction + Lean 4.37.1 (`--trust=0`) machine-checked TCB proofs**, **6 zero-crate Rust TCB binaries** (`dual-kernel-rs`, `binary-verifier-rs`, `sandbox-rs`, `tcb-kernel-rs`, `runtime-guard-rs`, and 255-bit Pedersen/CDS arithmetic ZK prover `zk-prover-rs`), **RFC 6962 transparency logs + hardware enclave quotes** (`shipwright enclave`), **Assume-Guarantee multi-service verification** (`shipwright compose`), **ddmin chaos-to-invariant synthesis** (`shipwright chaos`), **closed-loop Proof-Carrying Autopilot** (`shipwright autopilot`), **6 Enterprise Domain Packs** (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`), and **36 governed MCP tools** under the TAP Reference Monitor.

```text
Intent / GitHub Issue / OTLP Alert / Data Pipeline / IaC / Migration / Release
   │
   ▼
[1. Spec & Formal]   VIR-1 (Z3+Lean 4+TS) · k-Induction+Lean4 · Assume-Guarantee Compose · 6 Enterprise Z3 Provers
   │
   ▼
[2. Build]           build → test, in an isolated clone, with self-healing retries or up to three attempts
   ▼
[3. Verify]          review → spec_verification → compound_quality → ddmin chaos guards → Rust zk-prover-rs
   ▼
[4. F10 Fenced Ops]  OpsWriter · DataWriter · MigrationWriter · GithubWriter (FenceToken + IdempotencyKey via SideEffects)
   │
   ▼
[5. PQ & Enclave]    RFC 6962 Consistency + SEV-SNP/TDX Quote Integrity · Sealed Autopilot Receipts · GET /api/frontier/v18
```

> **Try it in 10 seconds (zero API keys):** run `shipwright demo` for all **43 live non-mocked stages** (including all v16/v17/v18 engines), or run `shipwright protocol --inductive --json`, `shipwright zk --circuit --json`, `shipwright enclave|compose|chaos|autopilot demo --json`.
> **Live Control Plane:** inspect `GET /api/frontier/v18`, `/v17`, `/v16`, `/v15`, `/v14`, `/v13`, and `/v12`–`/v7` on the Control Plane Studio dashboard (`ADR-0038–ADR-0043`).
> **Dogfooded in production:** Shipwright builds itself on this repository. Label an issue `shipwright` and watch the [live autonomous pipeline](https://github.com/sethdford/shipwright/actions/workflows/shipwright-pipeline.yml) execute end-to-end.

---

## Quick Start

### Prerequisites

- **[Bun](https://bun.sh) 1.2.19+**, `git` and `jq`
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)** (`claude`) and the **[GitHub CLI](https://cli.github.com)** (`gh`, authenticated)
- **Optional:** `z3` (live proofs), `tmux` (watch agents in panes), PostgreSQL 16 (multi-machine mode), Rust and Lean 4 (the machine-level verifiers)

### Install

```bash
# From source, with the dashboard
git clone --branch v15.0.1 https://github.com/sethdford/shipwright.git
cd shipwright
bun install && bun run dashboard:build && bun link

# Or the CLI only (no dashboard bundle)
bun add -g github:sethdford/shipwright#v15.0.1
```

> The npm package `shipwright-cli` is still 3.3.0 and the Homebrew tap is on 2.2.1, so neither gives you this release. The `curl` installer does not complete either.

### Run

```bash
# 28 checks, no API key. 22 need only z3; the other six need Rust, Lean 4 and Linux
shipwright demo

# Set up this machine, then check it
shipwright init
shipwright doctor

# In your repository: take an issue to a pull request
shipwright pipeline start --issue 42

# Open the dashboard at http://127.0.0.1:8767
shipwright dashboard start
```

---

## What's Inside

| Capability | Commands | What it does |
| --- | --- | --- |
| **Autonomous delivery** | `pipeline`, `loop`, `tournament`, `steward`, `worktree` | Runs issue-to-PR pipelines, bounded build and test loops, and parallel attempts judged against each other. The steward then fixes failing CI and answers review comments ([ADR-0017](docs/adr/0017-pr-steward.md), [ADR-0018](docs/adr/0018-outcome-trained-critic-and-adaptive-attempts.md)) |
| **Fleet and operations** | `daemon`, `fleet`, `sre`, `merge-train`, `canary` | Watches labeled issues across repositories, reacts to OTLP alerts, batches PRs that don't overlap, and rolls back on SLO breaches ([ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)) |
| **Safety gates** | `gates`, `breaker`, `budget`, `pause`, `guard` | Fail-closed dispatch control, plus action, information-flow and autonomy limits on what an agent may do ([ADR-0007](docs/adr/0007-safety-controls.md), [ADR-0037](docs/adr/0037-proof-carrying-causal-singularity-v12.md)) |
| **Specifications** | `spec`, `acceptance`, `satisfix`, `spec-check` | Compiles Markdown requirements to Z3, finds contradictions and vacuous specs, writes and locks tests before the code, and traces every requirement to evidence ([ADR-0015](docs/adr/0015-spec-first-acceptance-tests.md), [ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Proofs** | `prove`, `pcc`, `fuzz`, `mutate`, `twin`, `shadow` | Six built-in Z3 theorems about the shipped safety rules, 10 CVE checks, an 8-gate merge kernel under 250 lines, fuzzing, mutation tests, and replay against production twins ([ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md), [ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Machine-level verification** (v13 to v15) | `prove dual-kernel`, `lean`, `bitvec`, `binary`, `tcb`, `attest`; `guard sandbox` | Independent Rust and Lean 4 proof checking, 32- and 64-bit overflow proofs, ELF64 binary audits, and a `seccomp-bpf` sandbox for Linux ([ADR-0038](docs/adr/0038-v13-ai-research-verified-autonomy.md), [ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **Evidence and trust** | `trust`, `proof`, `redteam`, `ledger` | SLSA/in-toto receipts signed with Ed25519 or Sigstore, browser proof of the running app, exploit-gated scans, and an archive of every run ([ADR-0021](docs/adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0023](docs/adr/0023-exploit-gated-redteam-and-mcp-pinning.md)) |
| **Learning** | `memory`, `eval`, `bench`, `evolve-harness`, `rules` | Remembers what worked, evicts lessons when the code changes, and keeps a policy change only if it wins a paired evaluation ([ADR-0009](docs/adr/0009-closed-loop-learning.md), [ADR-0025](docs/adr/0025-reflective-pareto-evolution-and-otel-holdouts.md)) |
| **Routing and cost** | `route`, `model-route`, `cost`, `roi`, `harness` | Picks a model and effort by difficulty, can keep the reviewer on a different model family from the builder, and reports cost per merged PR ([ADR-0014](docs/adr/0014-adaptive-compute-router.md), [ADR-0026](docs/adr/0026-multi-model-mcp-sigstore-microvm.md)) |
| **Observability and interop** | `dashboard`, `dora`, `trace`, `mcp-server`, `a2a` | Live dashboard with DORA metrics and human controls, an MCP server with 21 tools, and an A2A v1.0 agent ([ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md)) |

Run `shipwright --help` for the short list, `shipwright capabilities` for a catalog that agents can read, or see the [generated reference](docs/reference/cli.md) for all 127 commands.

---

## What's New in v15

v15 connects the machine-level verifiers that v14 introduced ([ADR-0040](docs/adr/0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)):

- **`prove dual-kernel --lean4-bridge`** exports compiled Lean 4 proofs and rechecks them with an independent checker written in Rust.
- **`prove binary --require-cet`** also checks ELF64 files for Intel CET, a hardware defense against hijacked control flow.
- **`guard sandbox --hermetic`** adds process limits and tries to isolate the network before the `seccomp-bpf` filter goes on.
- **`prove attest`** runs these checks and writes one receipt, sealed with your machine's key.
- **`pcc verify --machine-tcb`** adds the native check as an optional ninth gate.

These are commands you run yourself, not pipeline stages. They need Rust, Lean 4 and Linux, and since v15.0.1 they work from any folder. `prove attest --verify` accepts only receipts sealed by a key you trust ([ADR-0044](docs/adr/0044-trusted-receipt-seals.md)). `prove lean` proves 48 theorems about the safety rules that production calls (job leases, daily budget, retries, stage order, agent patches, merge and auto-merge, the agent monitor, data flow) and 25 about models. The rest of the TypeScript is tested, not proved ([ADR-0046](docs/adr/0046-proofs-about-the-shipped-code.md)).

**Also new since v9:**

| Release | Highlights |
| --- | --- |
| **v14** | `prove lean` (25 Lean 4 theorems), `prove bitvec` (32- and 64-bit overflow proofs), `prove binary` (ELF64 audits), `prove tcb` (a native Rust copy of the core checks) and `guard sandbox` ([ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **v13** | `spec probe` finds trivial or vacuous specs, `spec repair` suggests fixes, `guard lock` locks a spec before work starts, `eval mutate-gates` tests the gates by injecting faults, `canary dro` bounds worst-case risk |
| **v12** | An assurance gate that runs before every pull request and that `--skip-gates` can't bypass. Also `spec vir`, `spec challenge`, `guard ifc`, `guard envelope`, `sre causal`, `merge-train crdt`, `route topology` and `replay effect` |
| **v11** | The last bash commands moved to TypeScript. Also `eval audit`, `optimize crystallize`, `rules audit-skills`, and tournament attempts that share findings |
| **v10** | Tool-call monitor on the MCP server, memory tied to file hashes, `rules evolve`, and a check for changes that merge cleanly but break each other |

The [v10 to v15 guide](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) covers each one, and the [v14 and v15 guide](https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/) has the machine-level detail. See [CHANGELOG.md](CHANGELOG.md) for full release notes and [docs/UPGRADING.md](docs/UPGRADING.md) for migration steps.

---

## Architecture

Shipwright is a modular monolith in strict TypeScript on Bun. `bun run arch` enforces the boundaries (rules F1 to F12) in CI:

```text
src/
├── contexts/        # 11 bounded contexts, imported only through index.ts
│   ├── delivery/        # Pipelines, build loop, tournaments, steward, merge trains, canary
│   ├── governance/      # ADRs, lessons, action guard, information flow, assurance envelopes
│   ├── integrations/    # GitHub, CI, webhooks, trackers, deploy, MCP and A2A
│   ├── intelligence/    # Model routing, cost, prediction, repository world model
│   ├── learning/        # Memory, retros, harness and rule evolution, self-play
│   ├── observability/   # Status, DORA, traces, causal analysis, ROI
│   ├── orchestration/   # Daemon, fleet, gates, breaker, budget, SRE
│   ├── planning/        # Spec compiler, triage, decomposition, acceptance tests
│   ├── platform/        # Setup, doctor, demo, environments, releases
│   ├── quality/         # Provers, merge kernel, fuzzing, mutation, evals, benchmark
│   └── teams/           # tmux sessions, team templates, recruiting
├── adapters/        # The only layer that touches files, processes, databases, HTTP or Claude
├── shared/kernel/   # Result types, shared ports, durability contracts, effect kernel
└── cli/             # Thin command wiring
dashboard/           # Dashboard UI and server
native/              # Rust verifiers and sandbox (no external crates)
lean/                # Lean 4 proofs of the core invariants
scripts/             # `sw` launcher and the remaining bash helpers
```

**Three deployment modes from one codebase ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md)):**

- **M1 Local:** embedded SQLite, no other infrastructure.
- **M2 Server:** a long-running daemon and dashboard, with roles and GitHub OAuth.
- **M3 Multi-machine:** shared PostgreSQL 16 (`SHIPWRIGHT_DATABASE_URL`) with fenced leases across workers.

---

## Development

```bash
bun install
bun run check:fast       # typecheck, architecture rules and unit tests
bun run check            # everything CI runs
bun run dashboard:test
bun run pack:verify      # clean-room package install, dashboard and Z3 proofs
```

---

## Documentation

- **Website and guides:** [sethdford.github.io/shipwright](https://sethdford.github.io/shipwright/) · [`llms.txt`](https://sethdford.github.io/shipwright/llms.txt)
- **Architecture and decisions:** [`docs/architecture.md`](docs/architecture.md) · [`docs/adr/README.md`](docs/adr/README.md) (ADR-0001 to ADR-0040)
- **CLI and environment switches:** [`docs/reference/cli.md`](docs/reference/cli.md) · [`docs/reference/switches.md`](docs/reference/switches.md)
- **Operations and security:** [`docs/safety-runbook.md`](docs/safety-runbook.md) · [`docs/dashboard-exposure.md`](docs/dashboard-exposure.md) · [`SECURITY.md`](SECURITY.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)

## License

MIT. See [LICENSE](LICENSE).
