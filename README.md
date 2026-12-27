<p align="center">
  <img src="website/src/assets/logo-dark.svg" alt="Shipwright" width="200">
</p>

<h1 align="center">Shipwright</h1>

<p align="center">
  <strong>The control plane for autonomous agents</strong><br>
  Claude Code agents do the work in a copy of your repository. Shipwright checks it, and decides what gets out.
</p>

<p align="center">
  <a href="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/ts-check.yml/badge.svg" alt="TypeScript Check"></a>
  <a href="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml"><img src="https://github.com/sethdford/shipwright/actions/workflows/m3-postgres-e2e.yml/badge.svg" alt="M3 Postgres E2E"></a>
  <img src="https://img.shields.io/badge/version-20.0.1-00d4ff?style=flat-square" alt="v20.0.1">
  <img src="https://img.shields.io/badge/runtime-TypeScript_on_Bun-00d4ff?style=flat-square" alt="TypeScript on Bun">
  <img src="https://img.shields.io/badge/interop-36_MCP_Tools_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="36 MCP Tools + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Website</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick start</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/pipeline/">Pipeline guide</a> ·
  <a href="https://sethdford.github.io/shipwright/record/">Merge record</a> ·
  <a href="#whats-new">What's new</a> ·
  <a href="docs/reference/cli.md">CLI reference</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">Docs for AI (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at a diff and leave the checking to you. Shipwright takes a GitHub issue through planning, building, testing and review, and opens a pull request with a record of what was checked.

- **Agents never hold your GitHub token.** They work in a throwaway copy. Only a patch comes back, and Shipwright judges it before it touches your repository.
- **Tests come first, and are locked.** New tests must fail before the build starts, and the agent can't edit them to pass.
- **Someone else reviews.** A reviewer that didn't write the code reads the change. No clear verdict means the stage fails.
- **The safety rules are proved.** Lean 4 and Z3 check the rules that decide on leases, budgets, retries and merges, in the code that ships. The rest of the code is tested, not proved ([ADR-0046](docs/adr/0046-proofs-about-the-shipped-code.md)).
- **It checks more than code.** Commands check Terraform plans, database migrations, API changes, data pipelines and production fixes. They judge a plan and never carry it out ([ADR-0070](docs/adr/0070-packs-check-plans-and-carry-none-out.md)).

```text
GitHub issue
   │
   ▼
[1. Plan]      read the issue, refuse hidden instructions, write a spec, a plan and a design
   ▼
[2. Build]     write and lock the tests, then build in a throwaway copy until they pass
   ▼
[3. Verify]    independent review, spec check, diff audit, secret scan
   ▼
[4. Deliver]   assurance gate, receipt and pull request, then fix failing CI and answer reviews
   ▼
[5. Merge]     only when the proved merge rule says yes. Otherwise it waits for you
```

> **Try it without an API key:** `shipwright demo` runs 43 checks on your machine.
>
> **Shipwright works on its own issues.** The [merge record](https://sethdford.github.io/shipwright/record/) counts every one it tried, including the ones that failed.

---

## Quick Start

### Prerequisites

- **[Bun](https://bun.sh) 1.2.19+**, `git` 2.40+ and `jq`
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)** (`claude`) and the **[GitHub CLI](https://cli.github.com)** (`gh`, authenticated)
- **Optional:** `z3` (live proofs), `tmux` (watch agents in panes), PostgreSQL 16 (multi-machine mode), Rust and Lean 4 (the machine-level verifiers)

### Install

```bash
# macOS or Linux; checks the download, then installs to ~/.local
curl -fsSL https://raw.githubusercontent.com/sethdford/shipwright/main/scripts/install-remote.sh | bash

# Homebrew, which also installs Bun, jq and tmux
brew install sethdford/shipwright/shipwright

# From source
git clone --branch v20.0.1 https://github.com/sethdford/shipwright.git
cd shipwright
bun install && bun run dashboard:build && bun link

# Or with Bun, from GitHub (no dashboard bundle)
bun add -g github:sethdford/shipwright#v20.0.1
```

> `curl` and Homebrew install the newest published release. The npm package `shipwright-cli` is still 3.3.0, so don't use it for now.

### Run

```bash
# 43 checks, no API key. Most need only z3; nine also need Rust or Lean 4, some of them on Linux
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
| **Checks beyond code** (v16 to v18) | `iac`, `migrate`, `contract`, `data`, `ops`, `supply-chain`, `comply`, `protocol`, `compose` | Checks a Terraform or Kubernetes file, a migration, an API change, a data pipeline, a production fix, a release or a service topology, most of them with Z3. A refusal exits with an error, so it can stop your CI job ([ADR-0041](docs/adr/0041-v16-universal-control-plane-enterprise-packs.md), [ADR-0070](docs/adr/0070-packs-check-plans-and-carry-none-out.md)) |
| **Safety gates** | `gates`, `breaker`, `budget`, `pause`, `guard` | Fail-closed dispatch control, plus action, information-flow and autonomy limits on what an agent may do ([ADR-0007](docs/adr/0007-safety-controls.md), [ADR-0037](docs/adr/0037-proof-carrying-causal-singularity-v12.md)) |
| **Specifications** | `spec`, `acceptance`, `satisfix`, `spec-check` | Compiles Markdown requirements to Z3, finds contradictions and vacuous specs, writes and locks tests before the code, and traces every requirement to evidence ([ADR-0015](docs/adr/0015-spec-first-acceptance-tests.md), [ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Proofs** | `prove`, `pcc`, `fuzz`, `mutate`, `twin`, `shadow` | Six built-in Z3 theorems about the shipped safety rules, 10 CVE checks, an 8-gate merge kernel under 250 lines, fuzzing, mutation tests, and replay against production twins ([ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md), [ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Machine-level verification** (v13 to v15) | `prove dual-kernel`, `lean`, `bitvec`, `binary`, `tcb`, `attest`; `guard sandbox` | Independent Rust and Lean 4 proof checking, 32- and 64-bit overflow proofs, ELF64 binary audits, and a `seccomp-bpf` sandbox for Linux ([ADR-0038](docs/adr/0038-v13-ai-research-verified-autonomy.md), [ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **Evidence and trust** | `trust`, `proof`, `redteam`, `ledger` | SLSA/in-toto receipts signed with Ed25519 or Sigstore, browser proof of the running app, exploit-gated scans, and an archive of every run ([ADR-0021](docs/adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0023](docs/adr/0023-exploit-gated-redteam-and-mcp-pinning.md)) |
| **Tamper evidence** (v17 and v18) | `zk`, `runtime`, `enclave`, `mesh`, `chaos`, `autopilot` | Disclose some audit facts and hide the rest, notice a changed binary, check log and enclave quotes, and hand proofs between repositories ([ADR-0042](docs/adr/0042-v17-distributed-temporal-zk-runtime-mesh.md), [ADR-0043](docs/adr/0043-v18-inductive-zk-enclave-autopilot.md)) |
| **Learning** | `memory`, `eval`, `bench`, `evolve-harness`, `rules` | Remembers what worked, evicts lessons when the code changes, and keeps a policy change only if it wins a paired evaluation ([ADR-0009](docs/adr/0009-closed-loop-learning.md), [ADR-0025](docs/adr/0025-reflective-pareto-evolution-and-otel-holdouts.md)) |
| **Routing and cost** | `route`, `model-route`, `cost`, `roi`, `harness` | Picks a model and effort by difficulty, can keep the reviewer on a different model family from the builder, and reports cost per merged PR ([ADR-0014](docs/adr/0014-adaptive-compute-router.md), [ADR-0026](docs/adr/0026-multi-model-mcp-sigstore-microvm.md)) |
| **Observability and interop** | `dashboard`, `dora`, `trace`, `mcp-server`, `a2a` | Live dashboard with DORA metrics and human controls, an MCP server (36 MCP tools), and an A2A v1.0 agent ([ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md)) |

Run `shipwright --help` for the short list, `shipwright capabilities` for a catalog that agents can read, or see the [generated reference](docs/reference/cli.md) for all 143 commands.

---

## What's New

| Release | Highlights |
| --- | --- |
| **v20** | Fixes for every run: a worker that lost its job stops, a stuck issue no longer holds up the daemon's queue, cancelling a run stops its agent, and `../` can't get around the protected-path guard. `moonshots verify` checks a file of yours. v20.0.1 is the first release of this line |
| **v19** | `moonshots demo`: twenty experimental engines on sample data, from smart contracts to air-gapped installs. Runs now use five of them (not released yet) |
| **v18** | v18.1 lets the pipeline finish more work by itself. It merges when the proved rule allows it, resolves conflicts with the base branch, waits when a run's budget is spent, splits big issues, closes test gaps before the review and rolls back a broken deploy. One daemon can serve a whole organization. Also `protocol --inductive`, `zk --circuit`, `enclave`, `compose`, `chaos` and `autopilot` |
| **v17** | `protocol`, `zk`, `runtime`, `contract` and `mesh`. `iac`, `ops` and `supply-chain` read real Terraform plans, alerts and lockfiles |
| **v16** | Six packs that check changes outside your code: `ops`, `data`, `iac`, `supply-chain`, `migrate` and `comply` |
| **v15** | Connects the machine-level verifiers: `prove dual-kernel --lean4-bridge`, `prove binary --require-cet`, `guard sandbox --hermetic`, `prove attest` and `pcc verify --machine-tcb` |
| **v14** | `prove lean` (Lean 4 theorems), `prove bitvec` (32- and 64-bit overflow proofs), `prove binary` (ELF64 audits), `prove tcb` (a native Rust copy of the core checks) and `guard sandbox` ([ADR-0039](docs/adr/0039-v14-lean4-and-machine-level-tcb.md)) |
| **v13** | `spec probe` finds trivial or vacuous specs, `spec repair` suggests fixes, `guard lock` locks a spec before work starts, `eval mutate-gates` tests the gates by injecting faults, `canary dro` bounds worst-case risk |
| **v12** | An assurance gate that runs before every pull request and that `--skip-gates` can't bypass. Also `spec vir`, `spec challenge`, `guard ifc`, `guard envelope`, `sre causal`, `merge-train crdt`, `route topology` and `replay effect` |
| **v11** | The last bash commands moved to TypeScript. Also `eval audit`, `optimize crystallize`, `rules audit-skills`, and tournament attempts that share findings |
| **v10** | Tool-call monitor on the MCP server, memory tied to file hashes, `rules evolve`, and a check for changes that merge cleanly but break each other |

Guides: [v19 and v20](https://sethdford.github.io/shipwright/guides/v19-v20-frontier-engines/) · [v18](https://sethdford.github.io/shipwright/guides/v18-inductive-zk-enclave-autopilot/) · [v17](https://sethdford.github.io/shipwright/guides/v17-distributed-zk-runtime-mesh/) · [v16](https://sethdford.github.io/shipwright/guides/v16-universal-control-plane/) · [v10 to v15](https://sethdford.github.io/shipwright/guides/v10-v15-verified-autonomy/) · [machine-level detail](https://sethdford.github.io/shipwright/guides/v14-v15-machine-verified-tcb/).

The machine-level checks are commands you run yourself, not pipeline stages, and they need Rust, Lean 4 and Linux. `prove lean` checks 73 Lean 4 theorems, 48 of them about the safety rules that production calls ([ADR-0046](docs/adr/0046-proofs-about-the-shipped-code.md)). `prove attest --verify` accepts only receipts sealed by a key you trust ([ADR-0044](docs/adr/0044-trusted-receipt-seals.md)). See [CHANGELOG.md](CHANGELOG.md) for full release notes and [docs/UPGRADING.md](docs/UPGRADING.md) for migration steps.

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
- **Architecture and decisions:** [`docs/architecture.md`](docs/architecture.md) · [`docs/adr/README.md`](docs/adr/README.md) (ADR-0001 to ADR-0091)
- **CLI and environment switches:** [`docs/reference/cli.md`](docs/reference/cli.md) · [`docs/reference/switches.md`](docs/reference/switches.md)
- **Operations and security:** [`docs/safety-runbook.md`](docs/safety-runbook.md) · [`docs/dashboard-exposure.md`](docs/dashboard-exposure.md) · [`SECURITY.md`](SECURITY.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)

## License

MIT. See [LICENSE](LICENSE).
