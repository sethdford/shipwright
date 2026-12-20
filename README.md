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
  <img src="https://img.shields.io/badge/version-7.0.1-00d4ff?style=flat-square" alt="v7.0.1">
  <img src="https://img.shields.io/badge/runtime-TypeScript_%2B_Bun-00d4ff?style=flat-square" alt="TypeScript + Bun">
  <img src="https://img.shields.io/badge/architecture-11_DDD_Contexts-4ade80?style=flat-square" alt="11 DDD Contexts">
  <img src="https://img.shields.io/badge/Z3_theorems-6%2F6_proved-4ade80?style=flat-square" alt="Z3 6/6 Proved">
  <img src="https://img.shields.io/badge/interop-MCP_%2B_A2A_v1.0-8b5cf6?style=flat-square" alt="MCP + A2A v1.0">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://sethdford.github.io/shipwright/">Documentation</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v8-beyond-frontier/">v8.0 Beyond-Frontier</a> ·
  <a href="https://sethdford.github.io/shipwright/guides/v7-zero-human-review/">v7.0 Zero-Human-Review</a> ·
  <a href="https://sethdford.github.io/shipwright/quick-start/">Quick Start</a> ·
  <a href="https://sethdford.github.io/shipwright/llms.txt">AI Docs (<code>llms.txt</code>)</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Why Shipwright?

Most AI coding tools stop at generating a diff and dumping it on a human reviewer. **Shipwright v8.0** is a **Beyond-Frontier, Self-Verifying Autonomous Software Factory (ADR-0031, ADR-0032, ADR-0033)** — gating ambiguous issues with an active entropy gate (`shipwright spec clarity`) and 4-bucket spec faithfulness checks (`shipwright spec faithfulness`), enforcing a 5-layer Proactive Boundary Assurance Stack (`shipwright boundary`), selectively micro-branching high-leverage steps (`< 5%` at `~1.08×` vs `4.19×` Best-of-N), coordinating interdependent multi-PR release campaigns (`shipwright campaign`), proving 8 mechanical gates in a self-verified `< 250`-LOC PCC merge kernel (`shipwright pcc` + Z3 `PCC-001` + SARIF 2.1.0), mining Socratic behavioral micro-regressions, and signing receipts with **Hybrid Post-Quantum Attestations (`hybrid_pq_v1`: Ed25519 + 67-chain WOTS-SHA256-w16)**.

```text
Intent / GitHub Issue / OTLP Alert
   │
   ▼
[1. Clarity & Spec]  shipwright spec clarity|milestones|compile|diff|faithfulness (Z3 unsat-core + 4-bucket probes)
   │
   ▼
[2. PASAC Sandbox]   shipwright boundary verify (5-layer BAS, no GH_TOKEN, safe-exit abstention) · <5% selective verifier
   │
   ▼
[3. 8-Gate Proof]    Z3 6/6 (incl. PCC-001) · SatisFix 100% + ProofGlass taint · PatchGuard 10-CVE · SpecGuard Pro SARIF
   │                 · ProofSquash review blueprints · Shadow-Twin replay · SWE-EVO multi-PR contract checks
   ▼
[4. <250-LOC PCC]    shipwright pcc verify → ALLOW_ZERO_HUMAN_MERGE + hybrid_pq_v1 (Ed25519 + WOTS-SHA256) receipt
   │
   ▼
[5. Canary & Learn]  shipwright canary (1%→10%→50%→100%) · Socratic trace rule compiler · MGM + SAGE self-play
```

> **Try it in 5 seconds (zero API keys):** run `shipwright demo` to watch all **16 live, non-mocked proofs** execute locally — Z3 `6/6` theorems (`PCC-001`), Z3 `unsat`-core spec contradiction detection, PatchGuard `CVE-2007-4559`, SatisFix 100%, `< 250`-LOC PCC kernel, progressive canary rollback, 4-bucket spec faithfulness, 5-layer PASAC boundary assurance, SWE-Verifier selective step economics, SGVR ambiguity gating, SWE-EVO campaign contracts, Socratic trace rules, and 67-chain `WOTS-SHA256-w16` post-quantum receipt verification.
> **Live v8.0 Control Plane:** inspect `GET /api/frontier/v8` (and `/api/frontier/v7`) on the dashboard for all 6 Beyond-Late-2026-Frontier engines (`ADR-0033`) and 5 `ai-research` v16 engines (`ADR-0032`).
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

## What's Inside Shipwright v7.0

Built as a **100% TypeScript-on-Bun modular monolith** across **11 Clean Architecture / DDD bounded contexts** (`119` CLI commands, `0` remaining bash commands, `0` baselined AST findings across `26/26` enforced fitness rules, `0` Biome warnings):

| Capability | Commands / Endpoints | What It Guarantees |
| --- | --- | --- |
| **Zero-Human-Review & `<250`-LOC PCC Kernel (v7.0)** | `shipwright spec`, `shipwright satisfix`, `shipwright exception`, `shipwright shadow`, `shipwright pcc`, `shipwright canary`, `GET /api/frontier/v7` | Compiles Markdown intent into Z3-checked `REQ-NNN` specs (`unsat`-core contradictions), enforces 100% SatisFix requirement traceability, routes only specs/TCB/irreversible boundaries to human review, proves 100% behavioral equivalence via Shadow Twin replay, verifies all 8 gates in a `246`-LOC zero-dependency PCC merge kernel (proved bypass-free by Z3 `PCC-001`), and auto-compiles canary SLO breaches into permanent `@smt-invariant`s ([ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md)) |
| **Formal Proofs & PatchGuard 10-CVE** | `shipwright prove --preset all \| --synthesize <file> \| --cve <file> \| --spec-lock` | Live Z3 SMT proofs (`6/6` theorems: `FENCE-001`, `BUDGET-001`, `TRUST-001`, `BREAKER-001`, `F10-001`, `PCC-001`), pure TS AST bug-finding, SpecGuard anti-vacuity & contract locking, 10 real CVE security-invariant templates, and optional Anthropic Rattle/AnTT backend ([ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md), [ADR-0028](docs/adr/0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md), [ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **Runtime Guards & BFT-SpecGuard** | `shipwright guard check \| simulate \| bft`, `shipwright redteam scan \| pin` | Pre-execution RefineAct safety automaton, asymmetric 1-honest-deterministic-verifier veto overriding correlated LLM peer juries (`N_eff`), scoped blast-radius guard, structural `<UNTRUSTED_DATA>` turn isolation, and MCP/skill SHA-256 pinning ([ADR-0023](docs/adr/0023-exploit-gated-redteam-and-mcp-pinning.md), [ADR-0029](docs/adr/0029-v6-beyond-the-frontier.md), [ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **DecisionDiff, Claim DAG & BOED** | Wired into `shipwright pipeline` & PR `ProofReceipt` | Detects undisclosed threshold/guard/error-handling mutations (auto-escalating to Dim-Factory `human_brief`), computes causal JADE-1 Claim DAG blast radius & trust score, and orders cheap deterministic checks ahead of LLM review via Kill-First BOED (>3x verification savings) ([ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **Ephemeral Twins & Signed Proofs** | `shipwright twin verify \| chaos`, `shipwright proof browser`, `shipwright trust sign \| verify \| gate` | Live loopback HTTP SaaS/webhook chaos twins, SSRF-guarded SHA-256 browser proof, SLSA/in-toto Ed25519 & keyless Sigstore OIDC/Rekor attestations, and 3-tier auto-merge trust gate ([ADR-0019](docs/adr/0019-run-the-app-proof.md), [ADR-0021](docs/adr/0021-signed-proof-attestations-and-trust-gate.md), [ADR-0026](docs/adr/0026-multi-model-mcp-sigstore-microvm.md)) |
| **Self-Evolving Factory & Multi-Model ROI** | `shipwright evolve-harness --mode mgm`, `shipwright self-play`, `shipwright model-route`, `shipwright roi` | Cross-lineage MGM scaffold evolution gated by Benjamini–Hochberg FDR & automatic `-35` spec-gaming slashing, 4-agent grounded SAGE self-play, multi-provider routing (Anthropic, OpenAI, Gemini, local vLLM/Ollama) with hard reviewer decorrelation ([ADR-0025](docs/adr/0025-reflective-pareto-evolution-and-otel-holdouts.md), [ADR-0029](docs/adr/0029-v6-beyond-the-frontier.md), [ADR-0030](docs/adr/0030-formally-verified-ai-research-safeguards.md)) |
| **Autonomous SRE, Fleet & Control Plane** | `shipwright daemon`, `shipwright sre`, `shipwright merge-train`, `shipwright mcp-server`, `GET /api/frontier/v7` | M1 SQLite / M3 PostgreSQL 16 fenced durability, event-driven GitHub webhook intake (`POST /api/webhook/github`), PatchGuard `μ > λ` queue stability, OTLP/HTTP canary rollback, speculative semantic merge trains, native MCP JSON-RPC 2.0 + streaming A2A v1.0, and live Control Plane Studio with HITL & SSE traces ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md), [ADR-0024](docs/adr/0024-a2a-v1-protocol-and-model-roi.md), [ADR-0027](docs/adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)) |

---

## Essential Commands

Run `shipwright --help`, run `shipwright demo` for an instant 10-stage live proof, or see the [generated CLI reference](docs/reference/cli.md) for all **119 commands**.

| Category | Key Commands |
| --- | --- |
| **v7.0 Zero-Human-Review** | `shipwright demo` · `shipwright spec compile\|check` · `shipwright satisfix verify` · `shipwright exception check` · `shipwright shadow mine\|replay\|compare` · `shipwright pcc init\|verify` · `shipwright canary evaluate` |
| **Delivery** | `shipwright pipeline start --issue <N>` · `shipwright loop "<goal>"` · `shipwright steward` · `shipwright merge-train plan` · `shipwright worktree` |
| **Formal Proofs & Safety** | `shipwright prove --preset all` · `shipwright prove --synthesize <file.ts>` · `shipwright prove --cve <file.ts>` · `shipwright guard check \| bft` · `shipwright trust sign \| gate` · `shipwright gates check` |
| **Testing & Twins** | `shipwright twin chaos` · `shipwright proof browser --url <url>` · `shipwright mutate` · `shipwright redteam scan` · `shipwright spec-check` |
| **Autonomy & Evolution** | `shipwright escalate assess` · `shipwright self-play run` · `shipwright evolve-harness --mode mgm` · `shipwright sre heal` · `shipwright immune scan` · `shipwright lead plan` |
| **Fleet & Interop** | `shipwright daemon start \| metrics` · `shipwright fleet` · `shipwright dashboard start\|stop\|status` · `shipwright mcp-server` · `shipwright a2a discover \| stream` · `shipwright roi` |

---

## Architecture (Clean DDD on Bun)

Shipwright enforces Clean Architecture boundaries at CI time via `bun run arch` (`F1–F12`, zero dependency violations, zero baselined debt):

```text
src/
├── contexts/               # 11 isolated DDD bounded contexts (imported only via index.ts)
│   ├── delivery/           # Pipelines, build loop, TaskDAG, Shadow Twin, Progressive Canary, DecisionDiff, Claim DAG, BOED, twins
│   ├── governance/         # Review-by-Exception policy, RefineAct action verifier, BFT-SpecGuard, lessons, immune system
│   ├── integrations/       # GitHub, CI, webhooks, trackers, deploy, A2A & MCP bridges
│   ├── intelligence/       # Adaptive router (default: apply), model decorrelation, Dim-Factory, world model
│   ├── learning/           # MGM evolution, BH-FDR calibration, genome slashing, SAGE self-play, memory
│   ├── observability/      # DORA metrics, cost/ROI attribution, OTLP holdouts, activity, status
│   ├── orchestration/      # Daemon, fleet, safety gates, circuit breaker, budget, queue stability (μ > λ)
│   ├── planning/           # Intent-to-Formal-Spec Z3 compiler, decomposition, AI Lead, acceptance-test integrity
│   ├── platform/           # 10-stage live demo, environment cache, doctor, cleanup, setup, release tooling
│   ├── quality/            # <250-LOC PCC kernel, Z3 6/6 & Rattle prover, SatisFix 100%, SpecGuard, PatchGuard 10-CVE, mutation
│   └── teams/              # Team templates, tmux session management, agent recruiting
├── adapters/               # Only layer allowed to touch I/O, processes, SQLite/Postgres, HTTP, git, Claude SDK
├── shared/kernel/          # Result<T, E>, shared ports, durability contracts (WorkQueue, RunJournal, Signals, SideEffects)
└── cli/                    # Thin command wiring (119 commands)
dashboard/                  # Control Plane Studio UI + 14 modular route handlers + /api/frontier/v7 + M3 Postgres reader
```

**Three deployment modes from one codebase ([ADR-0005](docs/adr/0005-durability-contract-and-deployment-modes.md)):**
- **M1 Local** — embedded SQLite (`$SHIPWRIGHT_STATE_DIR/durability.db`), zero external infrastructure.
- **M2 Server** — long-running `shipwright daemon` + Control Plane Studio dashboard (`RBAC` + GitHub OAuth).
- **M3 Multi-Machine** — shared PostgreSQL 16 durability (`SHIPWRIGHT_DATABASE_URL`) with fenced leases across worker pools.

---

## What's New in v7.0.1

- **6 Zero-Human-Code-Review Pillars & CEGAR Repair Loop ([ADR-0031](docs/adr/0031-v7-zero-human-code-review-pcc.md))** — `shipwright spec` (relational multi-variable & FSM Z3 `unsat`-core compiler), `shipwright satisfix` (100% `REQ-NNN` traceability & anti-satisficing diff scanner), `shipwright exception` (spec-first review-by-exception), `shipwright shadow` (differential traffic replay & invariant miner), `shipwright pcc` (`246`-LOC fail-closed 8-gate merge kernel + 6th live Z3 theorem `PCC-001`), CEGAR mechanical proof feedback injected into autonomous build loops, and `shipwright canary` (`1% → 10% → 50% → 100%` rollout with auto-compiled `@smt-invariant`s on SLO breach).
- **10-Stage Zero-Setup Live Demo (`shipwright demo`)** — proves all `6/6` Z3 theorems, PatchGuard `CVE-2007-4559`, RefineAct, BFT-SpecGuard, Dim-Factory, A2A/MCP, Z3 spec contradiction detection, SatisFix `100%`, PCC `8/8` merge authorization, and progressive canary rollback locally in ~7 seconds with zero API keys.
- **Control Plane `GET /api/frontier/v7` + Event-Driven Webhooks** — live v7.0 Zero-Human-Review Readiness scorecard alongside HMAC-SHA256 GitHub webhook → durable `WorkQueue` ingestion (`POST /api/webhook/github`) and Playwright WCAG 2.1 AA / reflow / bundle-budget gates.
- **AI-Research v16 Frontier Engines ([ADR-0032](docs/adr/0032-ai-research-v16-frontier-integration.md))** — `shipwright model-route cascade` (`CertifiedCascade` with exact Clopper–Pearson UCB), `shipwright spec diff` (`AutoSpec-Diff` Z3 semantic weakening prover), `ProofGlass` multi-hop transitive taint graph inside `SatisFix`/`G3_SATISFIX_100`, `shipwright exception blueprint` (`ProofSquash` dominator cutset blueprints auto-attached to escalated PRs), and `shipwright prove --polyglot <file> --sarif <out.sarif>` (`SpecGuard Pro` for Rust/C++/Solidity/Lean 4/Rattle with live Z3 `BitVec(64)` wraparound witnesses + OASIS SARIF 2.1.0 across `prove`/`satisfix`/`pcc`).
- **Zero-Debt Clean Engineering & Multi-Channel Distribution** — `119` TypeScript CLI commands (`100/100` bash ports complete, `71/100` legacy bash scripts deleted), `0` Biome warnings across `1,500+` files (including `dashboard/`), `0` baselined AST findings, native standalone Linux/macOS binaries, Homebrew archives, and `@sethdford/shipwright-cli@7.0.1` on GitHub Packages.

See [CHANGELOG.md](CHANGELOG.md) for full release notes and [docs/UPGRADING.md](docs/UPGRADING.md) for migration steps from v3/v4/v5/v6.

---

## Development & Verification

```bash
bun install
bun run check:fast   # Fast feedback (~15s): typecheck, lint, arch, core unit tests
bun run check        # Full CI verification: typecheck, lint, arch (F1-F12), test:ts, docs:check, port:check, parity
bun run dashboard:test
bun run pack:verify  # Clean-room tarball + packaged dashboard (/api/frontier/v7) + live Z3 6/6 E2E
```

---

## Documentation

- **Website & Guides:** [sethdford.github.io/shipwright](https://sethdford.github.io/shipwright/) · [v7.0 Zero-Human-Review Guide](https://sethdford.github.io/shipwright/guides/v7-zero-human-review/) · [`llms.txt`](https://sethdford.github.io/shipwright/llms.txt)
- **Architecture & Decisions:** [`docs/architecture.md`](docs/architecture.md) · [`docs/adr/README.md`](docs/adr/README.md) (`ADR-0001` to `ADR-0032`)
- **CLI & Env Switches:** [`docs/reference/cli.md`](docs/reference/cli.md) · [`docs/reference/switches.md`](docs/reference/switches.md)
- **Operations & Security:** [`docs/safety-runbook.md`](docs/safety-runbook.md) · [`docs/dashboard-exposure.md`](docs/dashboard-exposure.md) · [`SECURITY.md`](SECURITY.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)

## License

MIT — see [LICENSE](LICENSE).
