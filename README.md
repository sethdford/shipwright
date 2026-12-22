<p align="center">
  <img src="website/src/assets/logo-dark.svg" alt="Shipwright" width="200">
</p>

<h1 align="center">Shipwright</h1>

<p align="center">
  <strong>The Self-Verifying Autonomous Software Factory</strong><br>
  From a GitHub issue or production alert to a planned, built, tested and reviewed pull request.
</p>

<p align="center">
  <a href="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml/badge.svg" alt="TypeScript Check"></a>
  <a href="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml/badge.svg" alt="M3 Postgres E2E"></a>
  <img src="https://img.shields.io/badge/version-15.0.0-00d4ff?style=flat-square" alt="v15.0.0">
  <img src="https://img.shields.io/badge/commands-127_in_TypeScript-00d4ff?style=flat-square" alt="127 TypeScript commands">
  <img src="https://img.shields.io/badge/architecture-11_DDD_contexts-4ade80?style=flat-square" alt="11 DDD contexts">
  <img src="https://img.shields.io/badge/Z3_theorems-6%2F6_proved-4ade80?style=flat-square" alt="Z3 6/6 Proved">
  <img src="https://img.shields.io/badge/interop-MCP_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="MCP + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Documentation</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick Start</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/">What v10 to v15 added</a> ·
  <a href="docs/reference/cli.md">CLI reference</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">AI Docs (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at a diff and hand it to a human reviewer. Shipwright runs the whole delivery: it takes a goal, a GitHub issue or a production alert, plans the work, runs Claude Code agents in isolated clones, tests and reviews the result, and opens a pull request that carries a record of what was checked.

It is self-hosted and open source. Three rules shape it:

- **Agents are not trusted.** They never hold GitHub credentials, and their work reaches your checkout only as a patch that is judged first ([ADR-0011](docs/adr/0011-patch-handoff-trust-boundary.md)).
- **Gates fail closed.** A circuit breaker, retry limit and intake check guard automatic dispatch. A check that cannot run counts as a failure ([ADR-0007](docs/adr/0007-safety-controls.md)).
- **Claims are checked by something other than a model** wherever possible: tests, Z3 proofs, Lean 4 theorems and small Rust verifiers.

```text
GitHub issue / goal / OTLP alert
   │
   ▼
[1. Specify]  intake → spec_generation → plan → design
   ▼
[2. Build]    build → test, in an isolated clone, with self-healing retries or up to three attempts
   ▼
[3. Verify]   review → spec_verification → compound_quality → audit
   ▼
[4. Deliver]  pr (app proof, receipt, assurance gate) → steward (fix CI, answer reviews) → merge
   ▼
[5. Operate]  deploy → validate → monitor
```

Nine [pipeline templates](templates/pipelines) choose which stages run, from `fast` to `full`.

---

## Quick Start

### Prerequisites

- **[Bun](https://bun.sh) 1.2.19+**, `git` and `jq`
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)** (`claude`) and the **[GitHub CLI](https://cli.github.com)** (`gh`, authenticated)
- **Optional:** `z3` (live proofs), `tmux` (watch agents in panes), PostgreSQL 16 (multi-machine mode), Rust and Lean 4 (the machine-level verifiers)

### Install

```bash
# From source: everything, including the dashboard and native verifiers
git clone --branch v15.0.0 https://github.com/sethdford/shipwright.git
cd shipwright
bun install && bun run dashboard:build && bun link

# Or the CLI only (no dashboard bundle)
bun add -g github:sethdford/shipwright#v15.0.0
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
| **Proofs** | `prove`, `pcc`, `fuzz`, `mutate`, `twin`, `shadow` | Six built-in Z3 theorems, 10 CVE checks, an 8-gate merge kernel under 250 lines, fuzzing, mutation tests, and replay against production twins ([ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md), [ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Machine-level verification** (v13 to v15) | `prove dual-kernel`, `lean`, `bitvec`, `binary`, `tcb`, `attest`; `guard sandbox` | Independent Rust and Lean 4 proof checking, 32- and 64-bit overflow proofs, ELF64 binary audits, and a `seccomp-bpf` sandbox for Linux ([ADR-0038](docs/adr/0038-v13-ai-research-verified-autonomy.md), [ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **Evidence and trust** | `trust`, `proof`, `redteam`, `ledger` | SLSA/in-toto receipts signed with Ed25519 or Sigstore, browser proof of the running app, exploit-gated scans, and an archive of every run ([ADR-0021](docs/adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0023](docs/adr/0023-exploit-gated-redteam-and-mcp-pinning.md)) |
| **Learning** | `memory`, `eval`, `bench`, `evolve-harness`, `rules` | Remembers what worked, evicts lessons when the code changes, and keeps a policy change only if it wins a paired evaluation ([ADR-0009](docs/adr/0009-closed-loop-learning.md), [ADR-0025](docs/adr/0025-reflective-pareto-evolution-and-otel-holdouts.md)) |
| **Routing and cost** | `route`, `model-route`, `cost`, `roi`, `harness` | Picks a model and effort by difficulty, can keep the reviewer on a different model family from the builder, and reports cost per merged PR ([ADR-0014](docs/adr/0014-adaptive-compute-router.md), [ADR-0026](docs/adr/0026-multi-model-mcp-sigstore-microvm.md)) |
| **Observability and interop** | `dashboard`, `dora`, `trace`, `mcp-server`, `a2a` | Live dashboard with DORA metrics and human controls, an MCP server with 21 tools, and an A2A v1.0 agent ([ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md)) |

Run `shipwright --help` for the short list, `shipwright capabilities` for a catalog that agents can read, or see the [generated reference](docs/reference/cli.md) for all 127 commands.

---

## What's New in v15.0.0

v15 connects the machine-level verifiers that v14 introduced ([ADR-0040](docs/adr/0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)):

- **`prove dual-kernel --lean4-bridge`** exports compiled Lean 4 proofs and rechecks them with an independent checker written in Rust.
- **`prove binary --require-cet`** also checks ELF64 files for Intel CET, a hardware defense against hijacked control flow.
- **`guard sandbox --hermetic`** adds process limits and tries to isolate the network before the `seccomp-bpf` filter goes on.
- **`prove attest`** runs these checks and writes one tamper-evident receipt.
- **`pcc verify --machine-tcb`** adds the native check as an optional ninth gate.

These are commands you run yourself, not pipeline stages. They need a source checkout, run from its root, with Rust, Lean 4 and Linux. Two limits to know: `prove attest --verify` shows that a receipt was not altered but not who made it, and the Lean theorems are about models of the core rules, not the TypeScript itself.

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
