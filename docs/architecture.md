# Architecture

Shipwright is a modular monolith in strict TypeScript on Bun, migrating command by command from
bash (`scripts/`) to `src/`. Full design:
[the migration spec](superpowers/specs/2026-10-13-shipwright-ts-migration-design.md). Agent
instructions: [AGENTS.md](../AGENTS.md).

## Contexts

Eleven bounded contexts. The authoritative command → context mapping is
[`docs/plans/port/progress.json`](plans/port/progress.json); this table is the summary.

| Context       | Responsibility                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| delivery      | Pipelines, build loop, stages, worktrees; runs on the durability contract. In code: tournament builds (`shipwright tournament`), PR steward (`shipwright steward`, ADR-0017)                                        |
| orchestration | Daemon, dispatch, fleet, remote workers, connect, launchd, all on `WorkQueue`                                                                                                                                       |
| planning      | Triage, in-run decomposition (a feature DAG; it no longer files issues), the issue's acceptance contract (ADR-0015)                                                                                                 |
| quality       | One independent evaluator, holdout checks, test generation, evidence. In code: delivery scorecard, eval ratchet, head-to-head benchmark, merge verifier, run-the-app proof (ADR-0012, ADR-0013, ADR-0018, ADR-0019) |
| learning      | Memory, discovery, retros, one gated optimizer                                                                                                                                                                      |
| governance    | ADRs, policies, standards and approved lessons for agent prompts, plus the lesson mining, trial and promotion loop (ADR-0010)                                                                                       |
| intelligence  | Cost, the per-stage model and effort table, the adaptive compute router (ADR-0014) and the repository world model with its MCP server (ADR-0016)                                                                    |
| integrations  | GitHub, tracker intake, CI, webhooks, PR lifecycle                                                                                                                                                                  |
| observability | Status, DORA, vitals, logs, traces, dashboard over the journal                                                                                                                                                      |
| teams         | tmux sessions (a viewer only), team stages, reaper                                                                                                                                                                  |
| platform      | Doctor, setup, init, prep, upgrade, release, cached run environments (`shipwright env`, ADR-0020)                                                                                                                   |

Commands on the spec's don't-port list (§7.5) survive only as aliases or "removed" stubs that name
the replacement. Code so far:

| Context       | Commands in TypeScript (`src/`)                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| platform      | `hello`, `env` (ADR-0020), `doctor`, `cleanup`, `prep`, `auth`, `agent-card` (A2A v1.0, ADR-0024), `changelog`, `release`, `setup`, `upgrade`, `docs`, `init`, `db` |
| orchestration | `gates`, `breaker`, `budget`, `intake`, `pause`/`resume`/`paused`, `daemon`, `fleet`, `fix`, `remote`, `launchd`, `stall-detector`, `heartbeat`, `checkpoint`, `sre` (ADR-0027), Durability DST (ADR-0022) |
| delivery      | `pipeline`, `pipeline-composer`, `loop`, `worktree`, `context`, `tournament`, `steward` (ADR-0017), `merge-train` (ADR-0027), `trust` (SLSA/in-toto Ed25519 + Sigstore OIDC, ADR-0021, ADR-0026) |
| planning      | `triage`, `decompose`, `acceptance` (ADR-0015), `spec-check` (with `--emit-properties`, ADR-0022), `lead` (ADR-0027), `pm`, `strategic` |
| quality       | `scorecard`, `eval`, `bench`, `verify`, `proof`, `prove` (Z3 + Rattle/AnTT, ADR-0027, ADR-0028), `evidence`, `mutate`, `diff-verify`, `regression`, `architecture`, `review-rerun`, `redteam` (ADR-0023), `hygiene`, `testgen` |
| learning      | `failure`, `memory`, `discovery`, `retro`, `optimize`, `feedback`, `evolve-harness` (Reflective Pareto & Temporal Failure Graph, ADR-0025), `immune` (ADR-0027) |
| governance    | `governance` (`brief`, `check`, `list`, `propose`, `mine`, `reflect`, `promote`; ADR-0010), `oversight`                              |
| intelligence  | `cost`, `route` (ADR-0014), `model-route` (multi-provider ROI & cross-family review, ADR-0026), `repomodel` (ADR-0016), `decide`, `predict`, `intelligence` |
| integrations  | `ci`, `checks`, `pr`, `connect`, `github-app`, `github`, `deploy`, `tracker`, `webhook`, `a2a`, `mcp-server` (native MCP JSON-RPC 2.0, ADR-0026), fenced `GhGithubWriter` (F10) |
| observability | `status`, `vitals`, `dora`, `activity`, `ps`, `logs`, `trace`, `otel`, `stream`, `replay`, `instrument`, `dashboard`, `mission-control`, `public-dashboard`, `roi` (ADR-0024), `otel-compile` (ADR-0025) |
| teams         | `session`, `recruit`, `reaper`                                                                                                       |

All eleven bounded contexts are **100% migrated to strict TypeScript** (**100/100** legacy bash commands ported — **71** parity-green, **29** legacy bash scripts deleted, **0** bash commands remaining — plus **37** TypeScript-native commands = **108** registered CLI commands), enforced by `bun run arch` with **zero baselined AST findings** and tracked in [`docs/plans/port/progress.json`](plans/port/progress.json).

## Layers and rules

    cli/ ──► contexts/<ctx>/index.ts ──► application/ ──► domain/
     │                                       │
    main.ts ──constructs──► adapters/ ──implement──► ports (kernel or context)

| Path                              | Holds                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/shared/kernel/`              | `Result`, shared ports (`ProcessRunner`, `AgentRunner`, …), durability ports; types only |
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
| F10 | `gh` write subcommands only in `src/adapters/github/gh-github-writer.ts`; GitHub App installation token minting only in `src/adapters/github/github-app-token.ts` (`F10-bash-curl-github-writes` is `error`, no baseline). Every GitHub/integration writer port method, concrete `*Writer` adapter, and run-scoped durability write enforces `(FenceToken, IdempotencyKey)` via `SideEffects` (`tools/arch/f10-fence-check.ts`). Bash (`F10-bash-github-writes` is `error`, zero baseline): no direct `gh` writes, `gh api` writes, or `git push`; remaining bash scripts route through `scripts/lib/gh-write.sh` (`GhGithubWriter` + `SideEffects`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ast-grep, `f10-fence-check.ts`    |
| F11 | Bash: no `eval`/`command eval`/`source /dev/stdin <<<` or `source /dev/stdin <<EOF` with an expansion (ratcheted); no `sh -c`, `"$SHELL" -c`, `/usr/local/bin/bash -c` (any directory), `python -c`, `node -e`/`-p`/`--eval=`, `perl -E`, a here-string or unquoted heredoc into a shell, `echo "$x" \| bash` (data piped into a shell), `xargs sh -c` with `{}` in the code, or `ssh host "cmd $x"` built from data (ratcheted); no download run as code piped into a shell or interpreter (`error`, no baseline); no `${{` in Bash (`error`, no baseline; CI YAML lives in `templates/ci/` and is scanned by `workflow-injection.ts`); no `grep -q` reading a pipe (SIGPIPE under pipefail; use `grep >/dev/null`, `error`, no baseline); no BSD `date -j` or `date -r <epoch>` outside `scripts/lib/compat.sh` (use its date helpers, `error`, no baseline)                                                                                                                                                                                                                                                                                | ast-grep (Bash), findings ratchet |
| F12 | Dashboard: browser bundle and server never import each other and neither imports `src/` (D1); `services/` is the bottom layer (D2); routes never import `server.ts` or each other (D3); no cycles (D4); processes are spawned only by allowlisted services (`error`, no baseline; aliases of `Bun`, `createRequire`, `import … from "bun"` and computed `require` included), and an allowlisted service's raw command runner (`defaultRunner` in `claims.ts`, `runArgv` in `subprocess-guards.ts`) is never imported or exported; no shell command built from request data (`dashboard-no-shell-from-data`, ADR-0007)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | dependency-cruiser, ast-grep      |

Bash rules cover `scripts/**/*.sh`, `scripts/sw`, `.claude/hooks`, `claude-code/hooks`,
`completions/*.bash` and `install.sh`.

**Ratchets.** Remaining legacy violations of F11 are counted per rule and file in
[`findings-baseline.json`](../tools/arch/findings-baseline.json) by
[`ast-scan.ts`](../tools/arch/ast-scan.ts), which runs every ast-grep rule over the files git knows
(never a directory walk). Counts may only go down: a new file or a higher count fails, and so does a
count that dropped without tightening the baseline. A rule that reaches zero keeps an empty entry,
which fails the meta-test until the rule is promoted to `severity: error`. In CI,
`--against origin/<base>` also fails when this baseline or `arch-baseline.json` gained an entry or a
count against the merge base, so a baseline cannot be raised in the same PR that adds the debt. A rule
key that the merge-base baseline has and HEAD lacks also fails (a rename or removal would launder its
debt); a rule keeps its key, empty when it reaches zero.

Remaining ratcheted rules and burn-down targets:

| Rule                            | Owner      | Target                                                                            |
| ------------------------------- | ---------- | --------------------------------------------------------------------------------- |
| `F11-bash-no-eval-expansion`    | `delivery` | Zeroed when `scripts/sw-loop.sh` verification runner ports to TypeScript (Wave 2) |
| `F11-bash-no-shell-c-expansion` | `delivery` | Zeroed when `scripts/sw-loop.sh` verification runner ports to TypeScript (Wave 2) |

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
route GitHub writes and `git push` through `scripts/lib/gh-write.sh` (`GhGithubWriter` + SQLite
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

## Claude access

All Claude calls go through the `AgentRunner` port, implemented once in
[`src/adapters/agent/`](../src/adapters/agent) on `@anthropic-ai/claude-agent-sdk` (pinned).
`decide<T>` is one-shot, tool-less and schema-validated; `runTask` is agentic with an allowlist of
tools. Untrusted text is passed only as delimited data. The child environment is built from an
allowlist, so `GH_TOKEN` never reaches an agent. See ADR-0003. The bash agent launcher
([`scripts/lib/agent-exec.sh`](../scripts/lib/agent-exec.sh)) uses the same allowlist. Its limits: the
agent runs as the pipeline's own user, so same-user files (`~/.netrc`, gh and git config, keychain
items the user can unlock) and, on Linux, the parent's `/proc/$PPID/environ` stay readable. Real
isolation needs a separate user or a sandbox (the Wave 1c sandbox work, ADR-0006).

## Deployment modes and durability

One codebase, three modes; the mode is configuration (ADR-0005).

| Mode             | Durability adapter                               | Services                                 | Lands  |
| ---------------- | ------------------------------------------------ | ---------------------------------------- | ------ |
| M1 local         | SQLite (`bun:sqlite`, in-process)                | none                                     | Wave 1 |
| M2 server        | Postgres                                         | one Postgres                             | Wave 2 |
| M3 multi-machine | Postgres; workers pull over outbound connections | the same Postgres, over TLS or Tailscale | Wave 2 |

Run state goes through four ports in
[`src/shared/kernel/durability.ts`](../src/shared/kernel/durability.ts), never through ad-hoc files:

- `WorkQueue`: atomic claim with a lease, heartbeat, complete (terminal for both outcomes); dedupe
  key; `notBefore` (the timer wake); per-pool `maxActive`.
- `RunJournal`: append-only, per run; a lease appends only to its own run.
- `Signals`: durable approvals, cancel and pause.
- `SideEffects`: a reconcile-then-act ledger keyed by `IdempotencyKey`.

Each claim increments the item's lease epoch, which is its fence token. Every journal append and
every side effect checks it, so a machine that lost its lease can no longer write, push or comment.

Every adapter must pass
[`src/testing/contracts/durability-contract.ts`](../src/testing/contracts/durability-contract.ts).
The in-memory fake and the M1 SQLite durability adapter (`src/adapters/durability/sqlite`, backing
`$SHIPWRIGHT_STATE_DIR/durability.db`) both pass the contract suite, and TS state adapters
(`route`, `verify`, `repomodel`, and fenced `steward` writes) run on it. The legacy Wave 0
`EventLog` port runs [`event-log-contract.ts`](../src/testing/contracts/event-log-contract.ts) and
has no production callers (ADR-0005). Postgres joins in Wave 2, nightly and on adapter changes.

### Delivery loop (Wave 1, planned)

Stages and transitions are data in `delivery/domain`. A pure `decide(state, event) → Command` picks
the next step: run a stage, perform a side effect, await a signal, sleep, or finish. The orchestrator
interprets each command against the ports above. Gates are `awaitSignal('approve:<stage>')`; nothing
is auto-approved. Because the domain is pure, an external engine could interpret the same commands
later (ADR-0005).

## Safety controls

Spec §6.2, ADR-0007. Pure policies in `orchestration/domain` (`breaker`, `pause`, `budget`, `flow`,
`intake`) over the ports in `orchestration/ports.ts`; read adapters over `gh` and the bash state
files in `src/adapters/{github,state}`. One composition, `shipwright gates check --retry N`
(pause → breaker → budget → review WIP → fix loop, first closed gate wins, fail closed), is the only
"go" for every dispatch:

| Caller                                                 | Where                                                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bash daemon                                            | `scripts/lib/safety-gates.sh` (`safety_gates_ok`): once per poll cycle and per spawn; `patrol_issue_create` runs `intake check` before every auto-filed issue |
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

Generated reference: [`docs/reference/cli.md`](reference/cli.md) and
[`docs/reference/dependency-graph.md`](reference/dependency-graph.md) (`bun run docs:gen`).
