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
  <img src="https://img.shields.io/badge/version-12.0.0-00d4ff?style=flat-square" alt="v12.0.0">
  <img src="https://img.shields.io/badge/runtime-100%25_Zero--Bash_TypeScript-00d4ff?style=flat-square" alt="100% Zero-Bash TypeScript">
  <img src="https://img.shields.io/badge/architecture-11_DDD_Contexts_(156_CLI)-4ade80?style=flat-square" alt="11 DDD Contexts (156 CLI)">
  <img src="https://img.shields.io/badge/Z3_theorems-6%2F6_proved-4ade80?style=flat-square" alt="Z3 6/6 Proved">
  <img src="https://img.shields.io/badge/interop-MCP_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="MCP + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Documentation</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v9-post-frontier/">v9.0 Post-Frontier</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v8-beyond-frontier/">v8.0 Beyond-Frontier</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v7-zero-human-review/">v7.0 Zero-Human-Review</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick Start</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">AI Docs (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at generating a diff and dumping it on a human reviewer. **Shipwright v12.0** is a **100% Zero-Bash, Proof-Carrying, Non-Interferent, Causal Autonomous Software Factory (`ADR-0031–ADR-0037`)** — **156 pure TypeScript CLI commands** (`100/100` legacy bash commands retired, `0` remaining legacy bash command LOC) across **11 Clean Architecture / DDD bounded contexts**, uniting **Unified Verification IR (`VIR-1` → Z3 + Lean 4 + TS guards + Contrapuntal tables)**, **Specification Satisficing Detection** (`shipwright spec challenge`), **Purpose-Compiled Information-Flow Non-Interference (`guard ifc`, live Z3 proved)**, **Pre-Flight Verified Assurance Envelopes (`guard envelope`, live Z3 proved)**, **Causely OTLP↔AST↔Commit Root-Cause Localization (`sre causal`)**, **Symbol-Addressed Semantic AST-CRDT Workspaces (`merge-train crdt`)**, an **Algebraic Effect-Typed Capability Kernel with 100% Offline Time-Travel Replay (`replay effect`)**, **Difficulty-Aware Anti-Homogenization Topology Selection (`route topology`)**, and **Kernel-Locked Ouroboros Bounded Self-Evolution (`evolve-harness ouroboros`)** on top of v11/v10's CVDP verifier soundness auditing, 0-token workflow crystallization, Z3-proved TAP monitor, `< 250`-LOC PCC merge kernel, and **Hybrid Post-Quantum Attestations (`hybrid_pq_v1`)**.

```text
Intent / GitHub Issue / OTLP Alert
   │
   ▼
[1. VIR & Envelope]  shipwright spec vir (Z3+Lean 4+TS+Contrapuntal) · guard envelope (Z3) · sre causal (OTLP↔AST)
   │
   ▼
[2. IFC & Topology]  Purpose-Compiled IFC lattice (Z3 non-interference) · route topology (anti-homogenization) · TAP
   │
   ▼
[3. Build & CRDT]    0-token crystallized playbooks · AST-CRDT live ContractDelta · Symbolic Path Explorer · Schwarz
   │                 · spec challenge (anti-satisficing) · PatchGuard 10-CVE · Semantic merge · Shadow-Twin replay
   ▼
[4. <250-LOC PCC]    shipwright pcc verify → ALLOW_ZERO_HUMAN_MERGE + ToM-SWE taste + hybrid_pq_v1 receipt
   │
   ▼
[5. Replay & Evolve] shipwright replay effect (offline time-travel) · eval audit|ratchet · evolve-harness ouroboros
```

> **Try it in 5 seconds (zero API keys):** run `shipwright spec vir --demo`, `shipwright spec challenge --demo`, `shipwright guard ifc --demo`, `shipwright guard envelope --demo`, `shipwright sre causal --demo`, `shipwright merge-train crdt --demo`, `shipwright route topology --demo`, `shipwright replay effect --demo`, or `shipwright evolve-harness ouroboros --demo`.
> **Live Control Plane:** inspect `GET /api/frontier/v12` (Proof & Causal Glass) plus `/api/frontier/v9`–`/v7` on the dashboard (`ADR-0034–ADR-0037`).
> **Dogfooded in production:** Shipwright builds itself on this repository. Label an issue `shipwright` and watch the [live autonomous pipeline](https://github.com/sethdford/shipwright/actions/workflows/shipwright-pipeline.yml) execute end-to-end.

---

## 60-Second Quick Start

### Prerequisites

- **[Bun](https://bun.sh) 1.2.19+** (primary runtime)
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)** (`claude`) & **[GitHub CLI](https://cli.github.com)** (`gh`, authenticated)
- **Optional:** `z3` (live SMT-LIB2 proofs & PatchGuard 10-CVE), `tmux` (interactive pane viewer), PostgreSQL 16 (M3 multi-machine durability)

### Install & Run

```bash
# Install globally (Bun or npm)
bun add -g shipwright-cli
# or: npm install -g shipwright-cli

# Initialize Shipwright in your repository
shipwright init

# Run an autonomous issue-to-PR pipeline
shipwright pipeline start --issue 42

# Launch the Control Plane Studio dashboard (http://127.0.0.1:8767)
shipwright dashboard
```

---

## What's Inside Shipwright v9.0

Built as a **100% TypeScript-on-Bun modular monolith** across **11 Clean Architecture / DDD bounded contexts** (`121` CLI commands, `100/100` bash commands ported with `52` `ts-native`, `0` remaining bash command LOC, `0` baselined AST findings across `26/26` enforced fitness rules):

| Capability | Commands / Endpoints | What It Guarantees |
| --- | --- | --- |
| **Post-Late-2026-Frontier Suite (v9.0)** | `shipwright fuzz`, `shipwright harness`, `shipwright guard synthesize`, `GET /api/frontier/v9` | Autonomous differential & coverage-guided fuzzing with delta-minimized crash reproducers (`SWE-Fuzz`), HarnessTax token/retry overhead profiling & pruning, SHA-256 code-invalidated anti-inflation `ExpGraph` memory, live Z3 QF_LIA `PROVED_BYPASS_FREE` synthesized runtime guards, counterfactual causal credit assignment + `ToM-SWE` maintainer taste scoring, and `AlphaEvolve` equivalence-proved algorithmic evolution ([ADR-0034](docs/adr/0034-shipwright-v9-post-frontier-2027.md)) |
| **Beyond-Frontier & Hybrid PQ (v8.0)** | `shipwright spec clarity\|milestones\|faithfulness`, `shipwright boundary`, `shipwright campaign`, `GET /api/frontier/v8` | 4-bucket executable spec faithfulness (`Verus-SpecGym`), 5-layer PASAC Boundary Assurance Stack, `< 5%` selective step micro-branching (`~1.08×` vs `4.19×` BoN), SGVR ambiguity entropy gate, SWE-EVO multi-PR release campaigns, Socratic trace rule compiler, and `hybrid_pq_v1` (Ed25519 + 67-chain WOTS-SHA256) receipts ([ADR-0033](docs/adr/0033-shipwright-v8-beyond-2026-frontier.md)) |
| **Zero-Human-Review & `<250`-LOC PCC Kernel (v7.0)** | `shipwright spec`, `shipwright satisfix`, `shipwright exception`, `shipwright shadow`, `shipwright pcc`, `shipwright canary`, `GET /api/frontier/v7` | Compiles Markdown intent into Z3-checked `REQ-NNN` specs (`unsat`-core contradictions), enforces 100% SatisFix requirement traceability, routes only specs/TCB/irreversible boundaries to human review, proves 100% behavioral equivalence via Shadow Twin replay, verifies all 8 gates in a `246`-LOC zero-dependency PCC merge kernel (proved bypass-free by Z3 `PCC-001`), and auto-compiles canary SLO breaches into permanent `@smt-invariant`s ([ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Formal Proofs & PatchGuard 10-CVE** | `shipwright prove --preset all \| --synthesize <file> \| --cve <file> \| --spec-lock` | Live Z3 SMT proofs (`6/6` theorems: `FENCE-001`, `BUDGET-001`, `TRUST-001`, `BREAKER-001`, `F10-001`, `PCC-001`), pure TS AST bug-finding, SpecGuard anti-vacuity & contract locking, 10 real CVE security-invariant templates, and optional Anthropic Rattle/AnTT backend ([ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md), [ADR-0028](docs/adr/0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md), [ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **Runtime Guards & BFT-SpecGuard** | `shipwright guard check \| simulate \| bft \| synthesize`, `shipwright redteam scan \| pin` | Pre-execution RefineAct safety automaton, asymmetric 1-honest-deterministic-verifier veto overriding correlated LLM peer juries (`N_eff`), scoped blast-radius guard, structural `<UNTRUSTED_DATA>` turn isolation, and MCP/skill SHA-256 pinning ([ADR-0023](docs/adr/0023-exploit-gated-redteam-and-mcp-pinning.md), [ADR-0029](docs/adr/0029-v6-beyond-the-frontier.md), [ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **Ephemeral Twins & Signed Proofs** | `shipwright twin verify \| chaos`, `shipwright proof browser`, `shipwright trust sign \| verify \| gate` | Live loopback HTTP SaaS/webhook chaos twins, SSRF-guarded SHA-256 browser proof, SLSA/in-toto Ed25519 & keyless Sigstore OIDC/Rekor attestations, and 3-tier auto-merge trust gate ([ADR-0019](docs/adr/0019-run-the-app-proof.md), [ADR-0021](docs/adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0026](docs/adr/0026-multi-model-mcp-sigstore-microvm.md)) |
| **Autonomous SRE, Fleet & Control Plane** | `shipwright daemon`, `shipwright sre`, `shipwright merge-train`, `shipwright mcp-server`, `GET /api/frontier/v9` | M1 SQLite / M3 PostgreSQL 16 fenced durability, event-driven GitHub webhook intake (`POST /api/webhook/github`), PatchGuard `μ > λ` queue stability, OTLP/HTTP canary rollback, speculative semantic merge trains, native MCP JSON-RPC 2.0 + streaming A2A v1.0, and live Control Plane Studio with HITL & SSE traces ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md), [ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md), [ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)) |

---

## Essential Commands

Run `shipwright --help`, run `shipwright demo` for an instant **22-stage** live proof, or see the [generated CLI reference](docs/reference/cli.md) for all **121 commands**.

| Category | Key Commands |
| --- | --- |
| **v9.0 Post-Frontier** | `shipwright demo` · `shipwright fuzz corpus\|self-test` · `shipwright harness audit\|prune` · `shipwright guard synthesize` |
| **v8.0 Beyond-Frontier** | `shipwright spec clarity\|milestones\|faithfulness` · `shipwright boundary verify\|scope-check` · `shipwright campaign plan\|verify\|rollback` |
| **v7.0 Zero-Human-Review** | `shipwright spec compile\|diff` · `shipwright satisfix verify` · `shipwright exception check\|blueprint` · `shipwright shadow mine\|replay` · `shipwright pcc init\|verify` · `shipwright canary evaluate` |
| **Delivery** | `shipwright pipeline start --issue <N>` · `shipwright loop "<goal>"` · `shipwright steward` · `shipwright merge-train plan` · `shipwright worktree` |
| **Formal Proofs & Safety** | `shipwright prove --preset all` · `shipwright prove --synthesize <file.ts>` · `shipwright prove --cve <file.ts>` · `shipwright guard check \| bft` · `shipwright trust sign \| gate` · `shipwright gates check` |
| **Fleet & Interop** | `shipwright capabilities [--domain <ctx>] [--mcp] [--json]` · `shipwright mcp-server` (21 DDD tools) · `shipwright a2a discover \| stream` · `shipwright daemon start \| metrics` · `shipwright fleet` · `shipwright dashboard start\|stop\|status` · `shipwright roi` |

---

## Architecture (Clean DDD on Bun)

Shipwright enforces Clean Architecture boundaries at CI time via `bun run arch` (`F1–F12`, zero dependency violations, zero baselined debt):

```text
src/
├── contexts/               # 11 isolated DDD bounded contexts (imported only via index.ts)
│   ├── delivery/           # Pipelines (v6–v9 assurance), TaskDAG, Shadow Twin, Canary, SWE-EVO Campaigns, Hybrid PQ Receipts
│   ├── governance/         # Z3 Synthesized Runtime Guards, PASAC 5-layer BAS, RefineAct, BFT-SpecGuard, Exception policy
│   ├── integrations/       # GitHub, CI, webhooks, trackers, deploy, A2A & MCP bridges
│   ├── intelligence/       # HarnessTax pruner, AlphaEvolve equivalence, CertifiedCascade, Dim-Factory, world model
│   ├── learning/           # Anti-Inflation ExpGraph, Socratic trace compiler, MGM evolution, BH-FDR, SAGE self-play
│   ├── observability/      # Counterfactual multi-agent blame, ToM-SWE taste profile, DORA metrics, cost/ROI, OTLP
│   ├── orchestration/      # Daemon, fleet, safety gates, circuit breaker, budget, queue stability (μ > λ)
│   ├── planning/           # Z3 Spec compiler, 4-bucket faithfulness, SGVR clarity/milestones, AutoSpec-Diff, AI Lead
│   ├── platform/           # 22-stage live demo, environment cache, doctor, cleanup, setup, release tooling
│   ├── quality/            # SWE-Fuzz, <250-LOC PCC kernel, Z3 6/6 & Rattle prover, SatisFix + ProofGlass, PatchGuard 10-CVE
│   └── teams/              # Team templates, tmux session management, agent recruiting
├── adapters/               # Only layer allowed to touch I/O, processes, SQLite/Postgres, HTTP, git, Claude SDK
├── shared/kernel/          # Result<T, E>, shared ports, durability contracts (WorkQueue, RunJournal, Signals, SideEffects)
└── cli/                    # Thin command wiring (121 commands)
dashboard/                  # Control Plane Studio UI + 14 modular route handlers + /api/frontier/v6–v9 + M3 Postgres reader
```

**Three deployment modes from one codebase ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md)):**
- **M1 Local** — embedded SQLite (`$SHIPWRIGHT_STATE_DIR/durability.db`), zero external infrastructure.
- **M2 Server** — long-running `shipwright daemon` + Control Plane Studio dashboard (`RBAC` + GitHub OAuth).
- **M3 Multi-Machine** — shared PostgreSQL 16 durability (`SHIPWRIGHT_DATABASE_URL`) with fenced leases across worker pools.

---

## What's New in v12.0.0

- **Probe-and-Resume Execution Critic + Run-Ledger Adversarial Rubric** — `LOOP_COMPLETE` candidates are probed inside a disposable S₀ + S_cand git worktree (`GitProbeForkAdapter`, `memoryRef: baseRef`) using anti-gaming invariants plus historical failure checks synthesized from the durable Run Ledger (`LedgerCriticRubricAdapter`); rejections resume the exact builder session (`--resume`, F9-validated) with concrete execution counterexamples, and silent `+0 insertions` turns receive explicit diagnostic nudges.
- **Cheap AST Explorer + BATS + Trajectory-Informed Context Folding** — zero-LLM AST/import localization (`RepoModelLoopExplorer`) with a cheap read-only `haiku` fallback only when AST finds `< 2` files; live per-iteration `maxTurns`/`maxBudgetUsd`/`effort` scaling (`bats-budget.ts`); and bounded O(1) folded working memory (`context-folding.ts`) preventing context rot across multi-iteration loops.
- **Durable Run Ledger (`W2-08`/`W2-09`) & Git-History Holdout Eval Miner (`W2-23`)** — `shipwright ledger` records fenced run journals + date-partitioned CI archives, `shipwright eval mine` mines real bug-fix commits + regression tests into validated `HoldoutManifest` suites, and `e2e-gate.ts` ratchets real-service E2E coverage across `1,620` Biome-clean files.
- **6 Post-Frontier Engines (`ADR-0034`) + 11-Context DDD Surface** — `155` TypeScript CLI commands (`100/100` bash ports complete, `75/100` legacy bash scripts deleted, `25/25` parity suites passing), `21`-tool MCP server (`shipwright capabilities`), `22`-stage zero-setup `shipwright demo`, and live `Z3` + `Rattle` formal verification.

See [CHANGELOG.md](CHANGELOG.md) for full release notes and [docs/UPGRADING.md](docs/UPGRADING.md) for migration steps.

---

## Development & Verification

```bash
bun install
bun run check:fast   # Fast feedback (~15s): typecheck, lint, arch, core unit tests
bun run check        # Full CI verification: typecheck, lint, arch (F1-F12), test:ts, docs:check, port:check, parity
bun run dashboard:test
bun run pack:verify  # Clean-room tarball + packaged dashboard (/api/frontier/v6–v9) + live Z3 6/6 E2E
```

---

## Documentation

- **Website & Guides:** [sethdford.github.io/shipwright](https://sethdford.github.io/shipwright/) · [v9.0 Post-Frontier Guide](https://sethdford.github.io/shipwright/guides/v9-post-frontier/) · [v8.0 Beyond-Frontier Guide](https://sethdford.github.io/shipwright/guides/v8-beyond-frontier/) · [v7.0 Zero-Human-Review Guide](https://sethdford.github.io/shipwright/guides/v7-zero-human-review/) · [`llms.txt`](https://sethdford.github.io/shipwright/llms.txt)
- **Architecture & Decisions:** [`docs/architecture.md`](docs/architecture.md) · [`docs/adr/README.md`](docs/adr/README.md) (`ADR-0001` to `ADR-0034`)
- **CLI & Env Switches:** [`docs/reference/cli.md`](docs/reference/cli.md) · [`docs/reference/switches.md`](docs/reference/switches.md)
- **Operations & Security:** [`docs/safety-runbook.md`](docs/safety-runbook.md) · [`docs/dashboard-exposure.md`](docs/dashboard-exposure.md) · [`SECURITY.md`](SECURITY.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)

## License

MIT — see [LICENSE](LICENSE).
