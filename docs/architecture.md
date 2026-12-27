# Architecture

Shipwright is a modular monolith in strict TypeScript on Bun (`src/`), organized into
**11 Clean Architecture / DDD bounded contexts**. Every CLI command is TypeScript; `scripts/` keeps
the `sw` launcher and the bash helpers that have not been retired. An algebraic effect kernel
(`src/shared/kernel/effect-kernel.ts`) types what each effect may do and makes traces replayable.

Two directories sit outside the TypeScript runtime (ADR-0038, ADR-0039): `native/` holds 6 Rust programs
with no external crates (`dual-kernel-rs`, `binary-verifier-rs`, `sandbox-rs`, `tcb-kernel-rs`,
`runtime-guard-rs`, `zk-prover-rs`), and `lean/ShipwrightKernel/` holds the Lean 4 proofs of the safety rules in `src/shared/kernel/verified-core.ts`. The
`prove`, `guard sandbox`, `runtime` and `zk` commands build and run them from any folder; no pipeline stage
depends on them. Full migration design:
[the migration spec](superpowers/specs/2026-10-13-shipwright-ts-migration-design.md). Agent
instructions: [AGENTS.md](../AGENTS.md).

## Contexts

Eleven bounded contexts. The authoritative command → context mapping is
[`docs/plans/port/progress.json`](plans/port/progress.json); this table is the summary.

| Context       | Responsibility                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| delivery      | Pipelines, build loop, stages, worktrees, tournaments, PR steward (ADR-0017), merge trains, SLSA/Sigstore trust, DecisionDiff, JADE-1 Claim DAG, Kill-First BOED, scoped blast-radius guard, ephemeral production twins, Shadow-Twin replay (`shadow`), and Progressive Canary (`canary`, ADR-0031) |
| orchestration | Daemon, dispatch gates, circuit breaker, budget, intake, fleet, remote workers, launchd, autonomous SRE, and PatchGuard `μ > λ` queue stability — all on `WorkQueue`                                                |
| planning      | Intent-to-Formal-Spec Z3 compiler (`spec`, ADR-0031), triage, in-run decomposition (feature DAG), AI Lead / spec-sync drift gate, and locked spec-first acceptance contracts (ADR-0015)                              |
| quality       | `<250`-LOC PCC merge kernel (`pcc`, ADR-0031), SatisFix 100% traceability (`satisfix`), Z3 `6/6` (incl. `PCC-001`) & Rattle formal prover (`prove`), SpecGuard anti-vacuity & Spec-Lock, PatchGuard 10-CVE, scorecard, eval, benchmark, mutation & redteam |
| learning      | Memory, discovery, retros, MGM cross-lineage scaffold evolution, BH-FDR calibration, automatic spec-gaming genome slashing, and grounded 4-agent SAGE self-play                                                      |
| governance    | Spec-first Review-by-Exception policy (`exception`, ADR-0031), ADRs, approved lessons & promotion loop (ADR-0010), RefineAct action guard, BFT-SpecGuard arbiter, and Architectural Immune System                   |
| intelligence  | Cost, adaptive compute router (default: `apply`, ADR-0014), multi-model ROI router, a second reviewer from another company when one is set up (ADR-0066), Dim-Factory escalation, and repository world model |
| integrations  | GitHub (fenced `GhGithubWriter`, F10), tracker intake, CI, webhooks, deploy, PR lifecycle, native MCP JSON-RPC 2.0 server, and bidirectional A2A v1.0 SSE                                                           |
| observability | Status, DORA, vitals, logs, traces, OTLP holdout compiler, per-model ROI attribution, and Control Plane Studio dashboard (`/api/frontier/v6` to `/v9` and `/v12` to `/v19`)                                                                       |
| teams         | tmux sessions (a viewer only), team templates, agent recruiting, reaper                                                                                                                                             |
| platform      | zero-setup live `demo`, doctor, setup, init, prep, upgrade, release, auth, A2A agent card, and cached run environments (`shipwright env`, ADR-0020)                                                        |

Commands on the spec's don't-port list (§7.5) survive only as aliases or "removed" stubs that name
the replacement. All 143 TypeScript CLI commands, by context:

| Context       | Commands in TypeScript (`src/`)                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| platform      | `hello`, `demo` (live checks, no API key), `env` (ADR-0020), `doctor`, `cleanup`, `prep`, `auth`, `agent-card` (A2A v1.0, ADR-0024), `changelog`, `release`, `setup`, `upgrade`, `docs`, `init`, `db`, `capabilities`, `moonshots` (v19 engines, on sample data) |
| orchestration | `gates`, `breaker`, `budget`, `intake`, `pause`/`resume`/`paused`, `daemon`, `fleet`, `fix`, `remote`, `launchd`, `stall-detector`, `heartbeat`, `checkpoint`, `sre` (ADR-0027), queue stability (ADR-0030), Durability DST (ADR-0022), `ops` (ADR-0041), `runtime` (ADR-0042), `compose` (ADR-0043) |
| delivery      | `pipeline`, `pipeline-composer`, `loop`, `worktree`, `context`, `tournament`, `steward` (ADR-0017), `merge-train` (ADR-0027), `trust` (SLSA/in-toto Ed25519 + Sigstore OIDC, ADR-0021, ADR-0026), `twin` (ADR-0029), `shadow`, `canary` (ADR-0031), DecisionDiff / Claim DAG / Kill-First BOED (ADR-0030), `campaign` (ADR-0033), `migrate` (ADR-0041), `autopilot` (ADR-0043), `progress` |
| planning      | `spec` (Z3 `unsat`-core compiler, ADR-0031), `triage`, `decompose` (splits big issues, ADR-0064), `acceptance` (ADR-0015), `spec-check` (with `--emit-properties`, ADR-0022), `lead` (ADR-0027), `pm`, `strategic` |
| quality       | `pcc` (`<250`-LOC 8-gate merge kernel, ADR-0031), `satisfix` (100% `REQ-NNN` traceability, ADR-0031), `scorecard`, `eval`, `bench`, `verify`, `proof`, `prove` (Z3 `6/6` + Rattle/AnTT + SpecGuard + PatchGuard 10-CVE, ADR-0027..0031), `evidence`, `mutate`, `diff-verify`, `regression`, `architecture`, `review-rerun`, `redteam` (ADR-0023), `hygiene`, `testgen`, `fuzz` (ADR-0034), `data` and `supply-chain` (ADR-0041), `protocol` and `contract` (ADR-0042), `chaos` (ADR-0043) |
| learning      | `failure`, `memory`, `discovery`, `retro`, `optimize`, `feedback`, `evolve-harness` (MGM + BH-FDR + slashing, ADR-0025, ADR-0029, ADR-0030), `self-play` (SAGE, ADR-0029), `immune` (ADR-0027), `rules` (ADR-0035) |
| governance    | `exception` (Review-by-Exception policy, ADR-0031), `governance` (`brief`, `check`, `list`, `propose`, `mine`, `reflect`, `promote`; ADR-0010), `guard` (RefineAct + BFT-SpecGuard, ADR-0029, ADR-0030), `oversight`, `boundary` (ADR-0033), `iac` and `comply` (ADR-0041), `zk` (ADR-0042), `enclave` (ADR-0043) |
| intelligence  | `cost`, `route` (ADR-0014), `model-route` (multi-provider ROI and the second reviewer, ADR-0026, ADR-0066), `escalate` (Dim-Factory, ADR-0029), `repomodel` (ADR-0016), `decide`, `predict`, `intelligence`, `harness` (ADR-0034) |
| integrations  | `ci`, `checks`, `pr`, `connect`, `github-app`, `github`, `deploy`, `tracker`, `webhook`, `a2a`, `mcp-server` (native MCP JSON-RPC 2.0, ADR-0026), fenced `GhGithubWriter` (F10), `mesh` (ADR-0042) |
| observability | `status`, `vitals`, `dora`, `activity`, `ps`, `logs`, `trace`, `otel`, `stream`, `replay`, `instrument`, `dashboard`, `mission-control`, `public-dashboard`, `roi` (ADR-0024), `otel-compile` (ADR-0025), `ledger` |
| teams         | `session`, `recruit`, `reaper`                                                                                                       |

All 100 original bash commands are retired: ported to TypeScript, or removed with a stub that names
the replacement. The port tracker ([`docs/plans/port/progress.json`](plans/port/progress.json)) lists
them all, with the commands that were TypeScript from the start. `bun run arch` enforces the boundaries.

## Layers and rules

    cli/ ──► contexts/<ctx>/index.ts ──► application/ ──► domain/
     │                                       │
    main.ts ──constructs──► adapters/ ──implement──► ports (kernel or context)

| Path                              | Holds                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/shared/kernel/`              | `Result`, shared ports (`ProcessRunner`, `AgentRunner`, …), durability ports, and the pure helpers that several contexts use (ADR-0072) |
| `src/contexts/<ctx>/domain/`      | Pure logic: entities, state machines, policies                                           |
| `src/contexts/<ctx>/application/` | Use cases; depend on domain and ports only                                               |
| `src/contexts/<ctx>/index.ts`     | The context's public API; the only file others import                                    |
| `src/adapters/`                   | The only code that touches processes, files, network, env, tmux or Claude                |
| `src/cli/`                        | Thin commands: parse args, call one use case, render output                              |
| `src/main.ts`                     | Composition root: builds adapters and wires them into use cases                          |
| `src/testing/`                    | `createTestEnv()`, fakes and contract suites; never imported by production code          |

Example path: `src/cli/commands/hello.ts` → `src/contexts/platform/index.ts` →
`application/hello.ts` → `domain/greeting.ts`.

### Fitness rules

Enforced by `bun run arch` (part of `bun run check`). Every failure names the rule and the fix.
Why there are so many, and how ratchets work: [ADR-0008](adr/0008-fitness-functions-everywhere.md).
The current import graph is generated: [`docs/reference/dependency-graph.md`](reference/dependency-graph.md).

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Tool                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| F1  | Domain (and the kernel) is pure: no I/O, no Node or Bun built-ins                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | dependency-cruiser                |
| F2  | Application never imports `adapters/` or `cli/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | dependency-cruiser                |
| F3  | Contexts meet only at `index.ts`; production code never imports `src/testing/`; `src/` never imports `dashboard/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | dependency-cruiser                |
| F4  | No import cycles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | dependency-cruiser                |
| F5  | I/O only in `src/adapters`, `src/main.ts`, `src/cli.ts` and `src/testing`: `Bun` members, `fetch`, `process.env`, `node:fs`, `node:os`, `node:process`, `node:vm`, `node:module` (`createRequire`), `bun:ffi`, network modules; also `Bun`/`process`/`globalThis` used as values, `globalThis?.x`/`global.x`, `window`/`self`/`globalThis` with a computed key (`window["fetch"]`), `import.meta.env`, `import.meta.require`, computed `import()`/`require()`, `eval`/`Function`, `new Worker`/`WebSocket`. Out of scope: a `Function` constructor reached through a value (`({}).constructor.constructor`). Also bans new ad-hoc JSON/JSONL state adapters (`F5-no-adhoc-json-state`, #8814): adapter state goes through the `Durability` ports in `src/adapters/durability/sqlite` (pinned ignores cover only the legacy bash interop flag/cost/vitals-progress files, benchmark output dir and env cache manifest)                                                                                                                                                                                                                         | ast-grep                          |
| F6  | The Agent SDK is imported only by `adapters/agent/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ast-grep                          |
| F7  | Files ≤ 300 lines, functions ≤ 40 across `src/`, `dashboard/` (`dashboardFiles`/`dashboardFunctions`), and `scripts/` (`scriptFiles`/`scriptFunctions`); baselines may only shrink (`src/` is zero-baseline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | size ratchet                      |
| F8  | Tests use `createTestEnv()` paths, never the real home or environment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | ast-grep                          |
| F9  | No permission-bypass spelling (in one string, template or `+` chain of literals) and no GitHub token name in `src/` or `dashboard/` (tests, `adapters/github` and `adapters/agent/privilege-guard.ts` excepted). Only `adapters/agent/agent-sdk-runner.ts` imports the SDK as a value, and it has exactly one `query` call, after `assertAgentOptions`. A `query` call takes options that are an object literal whose `env:` is a literal or a call such as `agentEnv()`, with a literal `permissionMode`, or a variable that `assertAgentOptions()` checks. `assertAgentOptions()` allowlists option keys, reads own data properties only (no getters, symbols or non-plain prototypes), requires `permissionMode: "dontAsk"` and refuses GitHub tokens in the env, compared case-insensitively. The runner asserts a frozen copy and passes that same object to `query`. `agentEnv()` drops the tokens. Bash: bypass flags, and `claude` (bare, quoted, behind an absolute path, after `command` or a wrapper such as `timeout`/`gtimeout`, or as `"$CLAUDE_BIN"`) without `env -u GH_TOKEN -u GITHUB_TOKEN` before it (error, no baseline) | ast-grep, unit tests              |
| F10 | `gh` write subcommands only in `src/adapters/github/gh-github-writer.ts`; GitHub App installation token minting only in `src/adapters/github/github-app-token.ts` (`F10-bash-curl-github-writes` is `error`, no baseline). Every GitHub/integration writer port method, concrete `*Writer` adapter, and run-scoped durability write enforces `(FenceToken, IdempotencyKey)` via `SideEffects` (`tools/arch/f10-fence-check.ts`). Bash (`F10-bash-github-writes` is `error`, zero baseline): no direct `gh` writes, `gh api` writes, or `git push`; a bash script that has to write runs `src/adapters/github/fenced-write-cli.ts` (`GhGithubWriter` + `SideEffects`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ast-grep, `f10-fence-check.ts`    |
| F11 | Bash: no `eval`/`command eval`/`source /dev/stdin <<<` or `source /dev/stdin <<EOF` with an expansion (`error`, zero baseline); no `sh -c`, `"$SHELL" -c`, `/usr/local/bin/bash -c` (any directory), `python -c`, `node -e`/`-p`/`--eval=`, `perl -E`, a here-string or unquoted heredoc into a shell, `echo "$x" \| bash` (data piped into a shell), `xargs sh -c` with `{}` in the code, or `ssh host "cmd $x"` built from data (`error`, zero baseline); no download run as code piped into a shell or interpreter (`error`, no baseline); no `${{` in Bash (`error`, no baseline; CI YAML lives in `templates/ci/` and is scanned by `workflow-injection.ts`); no `grep -q` reading a pipe (SIGPIPE under pipefail; use `grep >/dev/null`, `error`, no baseline); no BSD `date -j` or `date -r <epoch>` outside `scripts/lib/compat.sh` (use its date helpers, `error`, no baseline)                                                                                                                                                                                                                                                                                | ast-grep (Bash), zero baseline    |
| F12 | Dashboard: browser bundle and server never import each other and neither imports `src/` (D1); `services/` is the bottom layer (D2); routes never import `server.ts` or each other (D3); no cycles (D4); processes are spawned only by allowlisted services (`error`, no baseline; aliases of `Bun`, `createRequire`, `import … from "bun"` and computed `require` included), and an allowlisted service's raw command runner (`defaultRunner` in `claims.ts`, `runArgv` in `subprocess-guards.ts`) is never imported or exported; no shell command built from request data (`dashboard-no-shell-from-data`, ADR-0007)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | dependency-cruiser, ast-grep      |

Bash rules cover `scripts/**/*.sh`, `scripts/sw`, `.claude/hooks`, `claude-code/hooks`,
`completions/*.bash` and `install.sh`.

**Zero-baseline enforcement.** [`findings-baseline.json`](../tools/arch/findings-baseline.json) is
`{}` and all **26/26** ast-grep rules run at `severity: error` with zero ratcheted rules pinned in
[`meta.test.ts`](../tools/arch/meta.test.ts). [`ast-scan.ts`](../tools/arch/ast-scan.ts) scans
every git-tracked file; in CI, `--against origin/<base>` ensures neither `findings-baseline.json`
nor `arch-baseline.json` can ever grow against the merge base.

**Meta-checks** ([`meta.test.ts`](../tools/arch/meta.test.ts),
[`depcruise-rules.test.ts`](../tools/arch/depcruise-rules.test.ts)): every ast-grep rule has a rule
test with valid and invalid cases, a message that starts with its family and names a fix, an owner,
a docs anchor here, and `files` that match a tracked file; the rule set, the ratcheted set, every
`files` glob and every allowlist (`ignores`) are pinned; `bun run arch` is exactly the checkers joined by
`&&`, with no operator that can swallow a failure; the SDK runner has exactly one `query` call; no
`ast-grep-ignore` comment exists in any file a rule covers (the rules' `files` globs: `src/`, `dashboard/`,
`tools/` test files, `scripts/`, the Bash hooks and completions, `install.sh`) or in the rule and rule-test
YAML under `tools/arch/`; `docs/` is not scanned; every dependency-cruiser rule
fires on a fixture; `bun run arch` runs every checker. [`CODEOWNERS`](../.github/CODEOWNERS) puts
`tools/arch/`, `sgconfig.yml`, the dependency-cruiser configs, `package.json`, the TS check workflow,
this doc, `dashboard/tsconfig.server.json` and `privilege-guard.ts` under the maintainer's review.

F10 in full: every GitHub/integration side effect goes only through the fenced, idempotent
`integrations` adapter, with a non-optional `FenceToken` and `IdempotencyKey` in the port signature
and non-optional `SideEffects` on the concrete writer adapter (`tools/arch/f10-fence-check.ts`).
Run-scoped `Durability` writes (`WorkQueue.heartbeat`, `WorkQueue.complete`, `RunJournal.append`,
`SideEffects.begin`, `SideEffects.finish`) also require a non-optional `FenceToken`. Bash callers
route GitHub writes and `git push` through `src/adapters/github/fenced-write-cli.ts` (`GhGithubWriter` + SQLite
`Durability`), and `F10-bash-github-writes` is enforced at `severity: error` with zero baseline.

Workflows: no `${{ }}` expression of any kind inside a `run:` script or an `actions/github-script`
`script:` body; values go through `env:`. This check is strict, with no baseline. A second check
fails a workflow that pipes, `||`-defaults or discards stderr of `gates check`, `bot-comments.sh`,
`retry-state.sh` or `pipeline-active.sh`, runs `gates check --no-github`, or sets
`continue-on-error` on the safety gates (fail closed, ADR-0007).

Config: [`.dependency-cruiser.cjs`](../.dependency-cruiser.cjs),
[`.dependency-cruiser.dashboard.cjs`](../.dependency-cruiser.dashboard.cjs),
[`sgconfig.yml`](../sgconfig.yml) with [`tools/arch/rules/`](../tools/arch/rules) and
[`tools/arch/utils/`](../tools/arch/utils), [`tools/arch/size-ratchet.ts`](../tools/arch/size-ratchet.ts)
with [`arch-baseline.json`](../tools/arch/arch-baseline.json),
[`tools/arch/f10-fence-check.ts`](../tools/arch/f10-fence-check.ts),
[`tools/arch/workflow-injection.ts`](../tools/arch/workflow-injection.ts),
[`tools/arch/workflow-fail-closed.ts`](../tools/arch/workflow-fail-closed.ts).

## Claude & multi-model access

All model calls go through the `AgentRunner` port in [`src/adapters/agent/`](../src/adapters/agent):
`AgentSdkRunner` (`@anthropic-ai/claude-agent-sdk`, pinned), `MultiModelRouterRunner` (Anthropic,
OpenAI, Google Gemini, local vLLM/Ollama with automatic 429/transient failover for calls without
tools), and `SandboxAgentRunner` (`docker`, `podman`, `bwrap`, plus Firecracker,
gVisor, and Kata MicroVM profiles, ADR-0006 & ADR-0026). `decide<T>` is one-shot, tool-less and
schema-validated; `runTask` is agentic with an explicit tool allowlist. Untrusted issue, PR, and
comment text is cleaned of hidden characters and goes into the user turn between two lines with a
random marker (`src/adapters/agent/untrusted.ts`). The child environment is built from an allowlist, so `GH_TOKEN` never
reaches an agent (ADR-0003, F9).

## Deployment modes and durability

One codebase, three modes; the mode is configuration (ADR-0005).

| Mode             | Durability adapter                               | Services                                 | Status  |
| ---------------- | ------------------------------------------------ | ---------------------------------------- | ------- |
| M1 local         | SQLite (`bun:sqlite`, in-process)                | none                                     | Shipped |
| M2 server        | SQLite or Postgres + Control Plane Studio        | local daemon + dashboard                 | Shipped |
| M3 multi-machine | Postgres; workers pull over outbound connections | shared PostgreSQL 16 over TLS/Tailscale  | Shipped |

Run state goes through four ports in
[`src/shared/kernel/durability.ts`](../src/shared/kernel/durability.ts), never through ad-hoc files:

- `WorkQueue`: atomic claim with a lease, heartbeat, complete (terminal for both outcomes); dedupe
  key; `notBefore` (the timer wake); per-pool `maxActive`.
- `RunJournal`: append-only, per run; a lease appends only to its own run.
- `Signals`: durable approvals, cancel and pause.
- `SideEffects`: a reconcile-then-act ledger keyed by `IdempotencyKey`.

Each claim increments the item's lease epoch, which is its fence token. Every journal append and
every side effect checks it, so a machine that lost its lease can no longer write, push or comment.

Every adapter passes
[`src/testing/contracts/durability-contract.ts`](../src/testing/contracts/durability-contract.ts):
the in-memory fake, M1 `SqliteDurability` (`src/adapters/durability/sqlite`, backing
`$SHIPWRIGHT_STATE_DIR/durability.db`), and M3 `PostgresDurability` (`src/adapters/durability/postgres`,
tested on a live `postgres:16-alpine` by `.github/workflows/m3-postgres-e2e.yml`).

### Delivery loop

Stages and transitions are pure data in `delivery/domain` (`pipeline-machine.ts`, `task-dag.ts`,
`kill-first-boed.ts`, `decision-diff.ts`, `claim-dag.ts`). A pure `decide(state, event) → Command`
drives execution across the durability ports above, while `pipeline-stage-v6.ts` evaluates every PR
diff through RefineAct, DecisionDiff silent-decision disclosure, JADE-1 Claim DAG blast-radius
propagation, Kill-First BOED verification planning, and Dim-Factory risk calibration before
rendering a signed `ProofReceipt`.

### Factory run

`bun run factory` (`tools/factory`, in CI as the `factory` job of `test.yml`, shared between three
machines with `--part 1/3`, so a release waits for it) runs the product as a user has it: the real daemon, pipeline, loop, Claude CLI, git, database and
agent sandbox. Only the model and GitHub are stand-ins on the same machine. Each scenario starts with
labeled issues in an empty home folder and makes something go wrong: an agent whose code never works,
one that rewrites the locked tests, a spent budget, a daemon killed in the middle of a build, a model
or a GitHub that is down. After each one the rules in `tools/factory/rules.ts` must hold: at most four
starts per issue, one pipeline per issue at a time, every billed token in the cost ledger, spend
within one call of the daily cap, and no commit on main without a merged pull request.
`bun run factory real-model` uses the real model instead, costs money, and judges the result with
tests that no agent has seen; `.github/workflows/e2e-integration.yml` runs it every week.
`bun run factory <name> --keep` runs one and keeps its folder. `FACTORY_SHIPWRIGHT_ROOT` points it at
another checkout, to see whether a rule catches an old bug. It needs Linux, for `/proc`.

`bun run factory:carry` deletes the machine of a run and lets another one finish it, as
`shipwright-pipeline.yml` does: once for a run that waits (`approve_run`, ADR-0057) and once for one that
failed after its pull request (`resume_run`, ADR-0089).

### Unfamiliar projects

`bun run foreign` (`tools/factory/foreign`) gives real, recently fixed issues of attrs, Express, fd and
urfave/cli to the whole pipeline. Each project is a local copy from before the fix with a stand-in for
GitHub, so nothing is posted upstream. The tests of the real fix, which no agent sees, judge the pull
request, and every try prints one line of JSON. `bun run foreign check` proves that those tests fail
before the fix and pass after it. `bun run foreign rehearse` uses a scripted engineer who knows the
fix, costs nothing, and shows whether Shipwright can work in that project at all. The real model runs
in `e2e-integration.yml` (scenario `foreign`, at most $10 for each project).

### Night bake

`bun run bake` is the factory run for hours; `.github/workflows/bake.yml` runs it every night with 200
issues. About four in ten go wrong on purpose: agents that break, cheat or commit a planted token, two
issues that edit the same file, a model that is overloaded. GitHub refuses one call in a hundred, and
the daemon is killed two to four times in the first half. Besides the rules of every factory run,
`tools/factory/bake-rules.ts` asks that every issue ends merged, waiting or failed, that good work
never fails, that bad work and the token never land, that no pipeline is silent for ten minutes, and
that memory, processes and open files stay level. The seed that a red run prints repeats its issues
and faults: `bun run bake --seed N`, shorter with `--issues` and `--minutes`.

At the end a bake decides again (`tools/factory/replay.ts`): it reads what Shipwright wrote down, asks
the proved rules of `verified-core.ts` the same questions, and fails when an answer differs. That
covers the stage order of every run, every retry, and every merge, whose size it measures in GitHub's
copy of the repository. It also runs the hidden tests of everything that was merged, together, on the
final main, and fails when the database grew by more than 200 KB per issue.

### Release bake

`.github/workflows/release-bake.yml` bakes every version tag for 24 machine hours: five machines with
different seeds, each fed new issues for 290 minutes (`bun run bake --fill 290`). `release.yml` calls
it and publishes nothing before all five are green, so a release comes about five hours after its tag.
When the bake is red, rerun its failed jobs only if the cause was outside Shipwright; otherwise fix it and
release a new tag. Started by hand with `real_model` on, it also lets the real model build five issues
(`bun run factory real-model-five`, at most $25); four must pass tests that no agent has seen.

## Safety controls

Spec §6.2, ADR-0007. Pure policies in `orchestration/domain` (`breaker`, `pause`, `budget`, `flow`,
`intake`) over the ports in `orchestration/ports.ts`; read adapters over `gh` and the bash state
files in `src/adapters/{github,state}`. One composition, `shipwright gates check --retry N`
(pause → breaker → budget → review WIP → fix loop, first closed gate wins, fail closed), is the only
"go" for every dispatch:

| Caller                                                 | Where                                                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipwright daemon`                                    | `src/contexts/orchestration/application`: once per poll cycle and per start; patrol runs `intake check` before every issue it files                            |
| `shipwright-dispatch.yml`, `shipwright-auto-retry.yml` | the composite action `.github/actions/safety-gates`; markers only from bot comments (`scripts/ci/`)                                                           |
| Dashboard and fleet workers                            | fleet token and request guard: [dashboard-exposure.md](dashboard-exposure.md)                                                                                 |

The breaker keeps no state: it folds the last 50 pipeline runs from GitHub Actions on every check,
so every machine and CI agree. Operating them: [safety-runbook.md](safety-runbook.md).

## Migration

Strangler via the router (ADR-0004). `scripts/sw` sends a command to `bun src/cli.ts` through
`run_ts` once its entry in `progress.json` is `parity-green`, `bash-deleted`, or `ts-native`;
reverting a port is one router line. Port status moves `bash` → `porting` → `parity-green` →
`bash-deleted`, and a bash script is deleted only at `bash-deleted`; greenfield TypeScript commands
use status and script `ts-native`. `bun run port:check` blocks premature routing and flags status/file
or command-registry drift; `bun run parity` runs the bash suites against the TypeScript command in a
sealed sandbox. Tooling: [`tools/port/`](../tools/port).

## Decisions

- [0001 TypeScript on Bun](adr/0001-typescript-on-bun.md)
- [0002 Modular monolith with Clean Architecture](adr/0002-modular-monolith.md)
- [0003 Claude Agent SDK behind one port](adr/0003-claude-agent-sdk.md)
- [0004 Strangler migration with bash suites as parity oracle](adr/0004-strangler-with-parity-oracle.md)
- [0005 Durability contract and three deployment modes](adr/0005-durability-contract-and-deployment-modes.md)
- [0006 Non-root, read-only, network-isolated agent sandbox and model decorrelation (proposed)](adr/0006-agent-sandbox-isolation.md)
- [0007 Safety controls gate every dispatch](adr/0007-safety-controls.md)
- [0008 Fitness functions everywhere, with ratchets for legacy code](adr/0008-fitness-functions-everywhere.md)
- [0009 Closed-loop learning (proposed)](adr/0009-closed-loop-learning.md)
- [0010 Repository lessons and a governance pack](adr/0010-repository-lessons-and-governance-pack.md)
- [0011 Agent output crosses into the trusted pipeline only as a patch (proposed)](adr/0011-patch-handoff-trust-boundary.md)
- [0012 A learned merge verifier, gated by its own calibration](adr/0012-learned-merge-verifier.md)
- [0013 Head-to-head benchmark: Shipwright against bare Claude Code on hidden tests (proposed)](adr/0013-head-to-head-benchmark.md)
- [0014 Adaptive compute router: route by difficulty, log every decision, apply only by opt-in](adr/0014-adaptive-compute-router.md)
- [0015 Spec-first acceptance tests: proven red, locked, and the build gate](adr/0015-spec-first-acceptance-tests.md)
- [0016 A repository world model that agents query through tools](adr/0016-repository-world-model.md)
- [0017 A PR steward fixes failing CI and answers review comments after the PR opens](adr/0017-pr-steward.md)
- [0018 Outcome-trained critic and adaptive attempts: label by code survival, stop early only when trusted](adr/0018-outcome-trained-critic-and-adaptive-attempts.md)
- [0019 Run-the-app proof in the PR, inside the trust boundary](adr/0019-run-the-app-proof.md)
- [0020 Agent-built, cached run environments](adr/0020-agent-built-environments.md)
- [0021 Cryptographic SLSA ProofReceipt attestations and 3-tier trust gate](adr/0021-signed-proof-attestations-and-trust-gate.md)
- [0022 Deterministic Simulation Testing for Durability and spec-to-property synthesis](adr/0022-durability-dst-and-spec-properties.md)
- [0023 Exploit-gated adversarial security and MCP/skill supply-chain pinning](adr/0023-exploit-gated-redteam-and-mcp-pinning.md)
- [0024 Linux Foundation A2A v1.0 protocol and per-model ROI attribution](adr/0024-a2a-v1-protocol-and-model-roi.md)
- [0025 Reflective Pareto harness evolution and closed-loop OTel holdout compilation](adr/0025-reflective-pareto-evolution-and-otel-holdouts.md)
- [0026 Multi-model routing, native MCP server, keyless Sigstore, OTLP canary rollback, and MicroVM sandboxes](adr/0026-multi-model-mcp-sigstore-microvm.md)
- [0027 Shipwright v5.0: Neuro-Symbolic Z3 proofs, Autonomous SRE, AI Lead/spec-sync, Immune System & Merge Train](adr/0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)
- [0028 Optional Anthropic Rattle/AnTT verification backend and TypeScript JSON-IPC sidecar bridge](adr/0028-rattle-antt-verification-backend-and-ts-ipc-bridge.md)
- [0029 Shipwright v6.0: MGM scaffold evolution, auto spec-synth, production twins, RefineAct guard, Dim-Factory & SAGE self-play](adr/0029-v6-beyond-the-frontier.md)
- [0030 Formally verified safeguards from ai-research: SpecGuard, PatchGuard 10-CVE, DecisionDiff, Claim DAG, BFT-SpecGuard, Kill-First BOED, BH-FDR & Queue Stability](adr/0030-formally-verified-ai-research-safeguards.md)
- [0031 Shipwright v7.0: Zero-Human-Code-Review, Proof-Carrying Change (<250-LOC PCC Kernel, Z3 Spec Compiler, SatisFix, Review-by-Exception, Shadow Twin & Progressive Canary)](adr/0031-v7-zero-human-code-review-pcc.md)
- [0032 AI-Research v16 Frontier Integration: CertifiedCascade, AutoSpec-Diff, ProofGlass, ProofSquash & SpecGuard Pro Polyglot SARIF 2.1.0](adr/0032-ai-research-v16-frontier-integration.md)
- [0033 Shipwright v8.0 Beyond-Late-2026-Frontier: 4-Bucket Spec Faithfulness, PASAC 5-Layer BAS, SWE-Verifier, SGVR Clarity, SWE-EVO Campaigns, Socratic Rules & Hybrid PQ Receipts](adr/0033-shipwright-v8-beyond-2026-frontier.md)
- [0034 Shipwright v9.0 Post-Late-2026-Frontier: SWE-Fuzz, HarnessTax Auto-Pruner, Anti-Inflation ExpGraph, Z3 Synthesized Runtime Guards, Counterfactual Credit + ToM-SWE & AlphaEvolve Equivalence](adr/0034-shipwright-v9-post-frontier-2027.md)
- [0035 Shipwright v10.0 SE 3.0: TAP Formally Verified Reference Monitor, MemTrace Provenance Memory, Schwarz Obligation-Local Proof Repair, RuleEvolve CLI & Pre-Merge Semantic Conflict Verifier](adr/0035-shipwright-v10-se3-verified-reference-monitor.md)
- [0036 Shipwright v11.0 Self-Compiling, Verifier-Audited Factory: CVDP-Verified Auditor, Neuro-Symbolic Workflow Crystallizer, Repo2Skill-Evo Skill-Rot Detector, Symbolic Path Explorer & Shared-Blackboard Teams](adr/0036-shipwright-v11-self-compiling-verifier-audited-factory.md)
- [0037 Shipwright v12.0 Proof-Carrying, Non-Interferent, Causal Singularity: VIR-1 (Z3+Lean 4+TS+Contrapuntal), Spec Satisficing, Purpose-Compiled IFC, Assurance Envelopes, Causely SCM, AST-CRDT, Effect-Kernel Replay, Topology & Ouroboros](adr/0037-proof-carrying-causal-singularity-v12.md)
- [0038 Shipwright v13.0 AI-Research v39.1.0 Verified Autonomy: Pre-Execution Honesty Spec Lock, Live Gate Mutator, Z3 #probe + B1–B8 Claim Gate, Rust Dual-Kernel + LRAT Verifier, De Bruijn AST + invariant_probes, AutoSpec-Fix CEGAR & Wasserstein-1 DRO TailCVaR](adr/0038-v13-ai-research-verified-autonomy.md)
- [0039 Shipwright v14.0 Lean 4 Machine-Checked TCB & Machine-Level Verification: Rust Full CIC Kernel, 25 Lean 4 TCB Theorems (--trust=0), QF_BV + LRAT Prover, ELF64/x86-64 Verifier, Z3-Proved seccomp-bpf Kernel Sandbox & Minimal Native Rust TCB](adr/0039-v14-lean4-and-machine-level-tcb.md)
- [0040 Shipwright v15.0 Closed-Loop Lean 4 ↔ Rust CIC Bridge, ELF64 Intel CET (IBT/SHSTK), Hermetic rlimit/Namespace seccomp-bpf Sandbox & Post-Quantum WOTS-SHA256-w16 Signed Machine ProofReceipts](adr/0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)
- [0041 Shipwright v16.0 Universal Formally Verified Autonomous Control Plane: 6 Enterprise Domain Packs (Ops, Data, IaC/FinOps, Supply-Chain, DB Migrations, Compliance) & F10 Fenced Writers](adr/0041-v16-universal-control-plane-enterprise-packs.md)
- [0042 Shipwright v17.0 Distributed Temporal Protocol BMC, Zero-Knowledge Compliance, Rust runtime-guard-rs, Enterprise Connectors, Z3 Liskov Contract Prover & Federated Proof Mesh](adr/0042-v17-distributed-temporal-zk-runtime-mesh.md)
- [0043 Shipwright v18.0 Unbounded k-Induction + Lean 4, Rust 255-bit Arithmetic ZK (zk-prover-rs), RFC 6962 + Hardware Enclave Quotes, Assume-Guarantee Compose, ddmin Chaos Synthesizer & Proof-Carrying Autopilot](adr/0043-v18-inductive-zk-enclave-autopilot.md)
- [0044 Receipts are verified against a trusted key](adr/0044-trusted-receipt-seals.md)
- [0045 A check that checked nothing does not pass](adr/0045-no-pass-without-evidence.md)
- [0046 Proofs are about the code that runs](adr/0046-proofs-about-the-shipped-code.md)
- [0047 The pipeline merges only what the proved rule allows](adr/0047-merge-follows-the-proved-rule.md)
- [0048 A lesson is a repair that made a failed check pass](adr/0048-lessons-from-repaired-failures.md)
- [0049 The steward resolves a conflict with the base branch](adr/0049-the-steward-resolves-base-conflicts.md)
- [0050 A run waits when its budget is spent](adr/0050-a-run-waits-when-its-budget-is-spent.md)
- [0051 Words ask a person, they do not stop a change](adr/0051-words-ask-a-person-they-do-not-stop-a-change.md)
- [0052 A broken deploy is rolled back when the template says so](adr/0052-a-broken-deploy-is-rolled-back.md)
- [0053 An adversarial round blocks only with a failing test](adr/0053-adversarial-rounds-block-only-with-a-failing-test.md)
- [0054 Acceptance tests get a second reader before they are locked](adr/0054-acceptance-tests-get-a-second-reader.md)
- [0055 The run retro files its own issues](adr/0055-the-run-retro-files-its-own-issues.md)
- [0056 The merge record counts every try](adr/0056-the-merge-record-counts-every-try.md)
- [0057 A CI run that waits for a person outlives its machine](adr/0057-a-waiting-ci-run-outlives-its-machine.md)
- [0058 The engineer can object to a locked acceptance test](adr/0058-the-engineer-can-object-to-a-locked-test.md)
- [0059 A check that gives no answer is asked again](adr/0059-no-answer-is-not-a-finding.md)
- [0060 The router sizes the team of an issue that nobody sized](adr/0060-the-router-sizes-the-team.md)
- [0061 Only a change that writes is asked what a repeated request does](adr/0061-only-a-change-that-writes-is-asked-about-repeats.md)
- [0062 A run that the queue started asks for its own retry](adr/0062-a-queued-run-asks-for-its-retry.md)
- [0063 `pr merge` follows the pipeline's own merge rule](adr/0063-pr-merge-follows-the-pipeline.md)
- [0064 A big issue becomes small ones](adr/0064-a-big-issue-becomes-small-ones.md)
- [0065 The dashboard asks shipwright for the runs](adr/0065-the-dashboard-asks-shipwright.md)
- [0066 A model of another company reviews last](adr/0066-a-model-of-another-company-reviews-last.md)
- [0067 A shared Postgres really shares the state](adr/0067-shared-postgres-really-shares-the-state.md)
- [0068 One implementation, and something starts it](adr/0068-one-implementation-that-something-starts.md)
- [0069 One size for one issue](adr/0069-one-size-for-one-issue.md)
- [0070 The enterprise packs check plans and carry none out](adr/0070-packs-check-plans-and-carry-none-out.md)
- [0071 A task of another agent is an issue](adr/0071-a-task-of-another-agent-is-an-issue.md)
- [0072 One implementation for a shared job](adr/0072-one-implementation-for-a-shared-job.md)
- [0073 Subtasks are built side by side, and the whole goal is built after them](adr/0073-subtasks-are-built-side-by-side-and-then-as-one.md)
- [0074 Speak A2A 1.0 as it is written](adr/0074-speak-a2a-1-0-as-it-is-written.md)
- [0075 A loop can work in a copy, with several agents](adr/0075-a-loop-can-work-in-a-copy-with-several-agents.md)
- [0076 A control acts on the run, or says that it cannot](adr/0076-a-control-acts-on-the-run-or-says-that-it-cannot.md)
- [0077 The questions from comparing words do not hold a merge](adr/0077-word-questions-do-not-hold-a-merge.md)
- [0078 Test gaps are closed before the review](adr/0078-test-gaps-are-closed-before-the-review.md)
- [0079 Daemons of several repositories share a store](adr/0079-daemons-of-several-repositories-share-a-store.md)
- [0080 One daemon works for the repositories of an organization](adr/0080-one-daemon-for-an-organization.md)
- [0081 Learning reads the run history](adr/0081-learning-reads-the-run-history.md)
- [0082 A fleet shares its workers by what waits](adr/0082-a-fleet-shares-its-workers.md)
- [0083 The second reader reports acceptance tests that reject a correct change](adr/0083-the-second-reader-reports-tests-that-are-too-strict.md)
- [0084 A strategic cycle proposes, and a person picks](adr/0084-a-strategic-cycle-proposes-and-a-person-picks.md)
- [0085 Gaps that the review names are closed beside the locked tests](adr/0085-gaps-that-the-review-names-are-closed-beside-the-locked-tests.md)
- [0086 Reviewers get a map of what the run recorded](adr/0086-reviewers-get-a-map-of-what-the-run-recorded.md)
- [0087 A pull request that the steward changed is checked again](adr/0087-a-pull-request-that-the-steward-changed-is-checked-again.md)
- [0088 The engines that can judge a real change run in `compound_quality`](adr/0088-engines-judge-records-that-a-project-makes.md)
- [0089 A retry goes on where the run stopped](adr/0089-a-retry-goes-on-where-the-run-stopped.md)
- [0090 A public benchmark with its rules written first](adr/0090-a-public-benchmark-with-its-rules-written-first.md)
- [0091 A fixed fault restarts what it stopped](adr/0091-a-fixed-fault-restarts-what-it-stopped.md)

Generated reference: [`docs/reference/cli.md`](reference/cli.md) and
[`docs/reference/dependency-graph.md`](reference/dependency-graph.md) (`bun run docs:gen`).
