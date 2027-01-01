# Shipwright — agent guide

Shipwright orchestrates autonomous Claude Code agent teams: delivery pipelines from issue to PR,
a daemon that processes labeled issues, fleet operations, memory, and cost and DORA metrics.
It is being migrated from bash (`scripts/`) to TypeScript on Bun (`src/`). Design:
`docs/superpowers/specs/2026-10-13-shipwright-ts-migration-design.md`.

## Definition of done

- `bun run check:fast` after each change (~10–25 s; a Stop hook runs it too).
- `bun run check` before you call work done (< 60 s). CI runs the same command.

A change is done when `bun run check` passes. Failure messages name the rule and the fix.

**In a Shipwright run** (the agent sandbox; your task ends with `LOOP_COMPLETE`) `check`, `check:fast` and `tour`
cannot pass: some tests need sockets, a browser, tmux or signals, which the sandbox refuses. Do not run them, and
do not compare their failures with a copy of the base. Run `bun run typecheck`, `bun run lint`, `bun run arch`,
`bun run docs:check` and `bun test <the folders you changed>`. The loop runs `check:build` (types, architecture rules,
lint) when you say you are done and sends failures back. The run tests your change after you, and CI runs the whole
check on the pull request.

## Layout (TypeScript)

- `src/contexts/<ctx>/domain` — pure logic. No I/O, no Node/Bun built-ins.
- `src/contexts/<ctx>/application` — use cases; depend on ports only.
- `src/contexts/<ctx>/index.ts` — the only file other code may import from a context.
- `src/shared/kernel` — `Result`, the shared and durability ports, and the pure helpers that several contexts use
  (options, counters, the event log, Z3, leases, hashes). Look here first: a copy of a function fails the check (ADR-0072).
- `src/adapters` — the only code that touches processes, files, network, env, tmux or Claude.
- `src/cli` — thin commands; `src/main.ts` wires adapters into use cases.

Target contexts: delivery, orchestration, planning, quality, learning, governance, intelligence,
integrations, observability, teams, platform. All eleven are in code; `docs/architecture.md` maps
each to its commands.

## Fitness rules (spec §3.3, ADR-0008)

`bun run arch` enforces: F1 pure domain · F2 application never imports adapters or cli · F3 contexts
only via `index.ts`; `src/` and `dashboard/` never import each other · F4 no cycles · F5 I/O (also
aliased globals, `node:os`, `node:vm`, `node:module`, `bun:ffi`, computed imports, `eval`) only in `src/adapters`, `src/main.ts`,
`src/cli.ts`, `src/testing`, and no new ad-hoc JSON/JSONL state adapters (`F5-no-adhoc-json-state`) · F6 Agent SDK only in `adapters/agent` · F7 files ≤ 300 lines,
functions ≤ 40 · F8 tests use `createTestEnv()` · F9 no GitHub token or permission bypass for agents ·
F10 `gh` writes only in `src/adapters/github/gh-github-writer.ts` (all GitHub/integration writer ports, concrete `*Writer` adapters, and run-scoped durability writes enforce `FenceToken` + `IdempotencyKey` via `SideEffects` in `tools/arch/f10-fence-check.ts`; `F10-bash-github-writes` is `error` with zero baseline) · F11 bash: no `eval`/`sh -c`/
`python -c` with expansions, no `curl | sh`, no `${{`, no `| grep -q`, no BSD `date -j`/`date -r` · F12 dashboard layers, subprocesses only in
allowlisted services, no shell string from data · workflows never swallow gate or marker errors.
Bash and `dashboard/server.ts` debt is ratcheted (`tools/arch/findings-baseline.json`): never add a
finding; after removing some, run `bun tools/arch/ast-scan.ts --write-baseline`. Never suppress a rule
in place.

## Scorecard

`docs/reference/command-scorecard.md` scores every command: tests run at least 80% of its lines, and
Sonar's rules find nothing. CI (`command-scorecard.yml`) fails when a command gets worse, and a new
command must meet the bar. After `bun install` in `tools/assurance/sonar`, `bun run lint` runs Sonar's rules on
the files you changed; after improving a command, run `bun run scorecard --write`. Never loosen `tools/assurance/scorecard-baseline.json`.

## Tour

`bun run tour` types every command for real on a computer where four runs already happened (about a
minute; `bun run tour cost dora` for some). It checks the answer, `--help`, a bad option, and that all
views agree. A new command needs a stop in `tools/tour/stops.ts`; a new view of runs reads
`RunHistoryReader` and gets a line in `tools/tour/story.ts`.

## Verified core

Safety decisions (lease, budget, retries, stage order, agent patches, merge, monitor, data flow) live in `src/shared/kernel/verified-core.ts`
(ADR-0046). After changing it run `bun run proofs:gen`, then `bun run proofs:mutants` (needs `lean`). Fix the
code or prove the new promise in `lean/ShipwrightKernel/CoreTheorems.lean`; never edit the generated files.
The pipeline's `merge` stage follows the auto-merge rule or waits for a person (ADR-0047); `--skip-gates` never
answers for one.

## Deployment modes and state

One codebase, three modes; the mode is configuration: M1 local (embedded SQLite), M2 server
(long-running daemon and dashboard), M3 multi-machine (pull workers, shared Postgres).
Run state goes through the durability ports in `src/shared/kernel/durability.ts` (`WorkQueue`,
`RunJournal`, `Signals`, `SideEffects`; spec §6.1), never through ad-hoc files. Every write carries
the lease's fence token; a stale fence fails.

## Migration

- `docs/plans/port/progress.json` is the source of truth for what is ported. Pick the next `bash`
  entry and port it into its context. Make its parity suite pass and set its status to
  `parity-green` first; only then flip its router line in `scripts/sw` to `run_ts`.
- Use the `port-bash-command` skill and the `porter` subagent for this.
- Never route a command to TypeScript before its parity suite passes (`bun run port:check`, `bun run parity`).

## Safety

- No `${{ }}` expression of any kind inside a workflow `run:` script; use step `env:` or `$GITHUB_*` (#8533).
- Never build a shell command string from request, issue, PR or model data, anywhere. Pass an argv
  array (`ProcessRunner`, `execFileSync`) with validated input (#8534).
- Claude calls go through the `AgentRunner` port only; untrusted text is passed as data in the user turn.
  In bash, issue, PR and comment text goes through `scripts/lib/untrusted.sh` (sanitize, then refuse
  clear injection attempts) before any prompt.
- Agent output reaches the trusted checkout only as a judged patch (`scripts/lib/patch-handoff.sh`,
  ADR-0011), tournament winners included. Never add a path that commits or copies agent-written files
  into the checkout another way.
- Agents never receive `GH_TOKEN`/`GITHUB_TOKEN`, `bypassPermissions` or `--dangerously-skip-permissions` (F9).
- GitHub side effects (push, PR, comment, label, merge) only through the `integrations` adapter, with an
  `IdempotencyKey` and a `FenceToken` (F10).
- Tests use `createTestEnv()`; never touch the real `HOME`, `~/.shipwright` or tmux server.
- Dispatch, retries and auto-filing pass `shipwright gates check --retry N` / `intake check` first;
  exit 0 is the only "go" and every gate fails closed. Workflows read `SHIPWRIGHT-*` markers only via
  `scripts/ci/bot-comments.sh`. Never run `gates check`/`breaker check` on the real repo to look
  (they write the incident issue); use `breaker status`. Operators: `docs/safety-runbook.md` (ADR-0007).

## Bash (until each command is ported)

Bash 3.2 compatible, `set -euo pipefail`. Run suites with `bash scripts/sw-test-all.sh --pattern <re>`;
the runner isolates tmux. Details: `.claude/rules/bash.md`. Legacy command reference:
`docs/reference/legacy-guide.md`.

## Docs

A change that affects what the README, the docs or the website say updates them in the same PR.
`bun run docs:check` fails on a wrong version or count, a command missing from the reference pages, or a release
without a README entry and a website guide; `bun run docs:gen` fixes the generated parts. Prose is yours to check.

What a user notices gets an entry in a file of its own, `changelog.d/<group>-<short-name>.md` (see its README). Never edit
`CHANGELOG.md`: two changes that both add a line there conflict on GitHub.

`docs/architecture.md`, `docs/adr/` (index in its README), every env switch in `docs/reference/switches.md`,
generated `docs/reference/` (`bun run docs:gen`). A new switch or event goes into switches.md and the
website guide in the same PR.
