# 0068. One implementation, and something starts it

Status: accepted
Date: 2026-12-25
Extends: [ADR-0008](0008-architecture-fitness-functions.md)

## Context

The port to TypeScript (specified in October 2026) replaced the bash commands one by one, and each command's
script was deleted when its replacement took over. The libraries under them stayed. By v18 they were 68 scripts
with 30,000 lines: a second pipeline, a second daemon and a second build loop. No command, workflow or hook could
start any of them, but

- 41 test suites kept testing them, so a green run said less about Shipwright than it seemed to;
- the switch reference listed 12 settings that only they read, such as `PIPELINE_ATTEMPTS` and `SW_REQUIRE_CI`;
- the risk tiers in `config/policy.json` rated scripts that no longer existed as high risk, and the TypeScript that
  replaced them as low;
- people and agents that searched the code found two answers to most questions, one of them wrong.

## Decision

1. **Each job has one implementation.** When a new one takes over, the change that connects it deletes the old one,
   with its helpers, tests and settings. Git keeps the history; the tree does not.
2. **Every bash script is started or sourced by something that runs.** `tools/arch/bash-reachability.ts` follows the
   names from the CLI, the workflows, the hooks and `src/`. A test, a page or a list of paths does not count.
   `tools/arch/bash-functions.ts` asks the same of every function in those scripts.
3. **Every documented switch is read by some code.** `bun run docs:check` fails on a row for a switch that nothing
   reads. `tools/arch/policy-settings.test.ts` asks the same of every setting in `config/policy.json` and its
   schema. The daemon, pipeline, quality and recruit settings there had outlived the bash that read them.
4. **What the old code knew is kept as data.** Before the bash failure classifier was deleted, it and the TypeScript
   one agreed on all 1,786 rows of the fuzz corpus. Those answers are now the expected values of the test.

## Consequences

- The bash that remains does work that has to be bash: the install and release scripts, the tmux helpers, the CI
  helpers, and the sandbox and patch handoff that wrap an agent's process.
- The Linear and Jira senders are gone from the tree. Nothing had called them since v7.0, and the tracking guide
  already said so.
- Setting one of the removed switches still does nothing, as before. It is no longer promised.
