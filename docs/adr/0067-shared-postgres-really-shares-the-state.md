# 0067. A shared Postgres really shares the state

Status: accepted
Date: 2026-12-24
Extends: [ADR-0005](0005-durability-contract-and-deployment-modes.md)

## Context

The Postgres store was written and tested, and the docs promised it for `SHIPWRIGHT_MODE=m3`. But no command
opened it: every command, the daemon and the bash GitHub bridge opened the local SQLite file, whatever the
settings said, and without a word. Connecting it showed what the tests could not, because they translated its
SQL to SQLite:

- a second work item for the same run failed the transaction instead of answering "duplicate", and a pipeline failed;
- two machines that started on an empty database at once could not both create the tables;
- of two processes that wrote to one stream at once, one lost its entry;
- a daemon could take an approved run whose worktree is on another machine, and judged another machine's
  process by looking for its number among its own.

## Decision

1. **One place decides.** `openDurability` gives every command the store of `SHIPWRIGHT_MODE` and
   `SHIPWRIGHT_DATABASE_URL`. The commands that show the run history read the same store.
2. **No silent fallback.** Settings that make no sense stop the command with exit code 2. A server that can't be
   reached fails the call. It never reads as "no budget", "nothing spent" or "no runs".
3. **What belongs to a machine stays there.** On a shared store the approved runs and the stop signal carry the
   machine's name, and `max_parallel` counts per daemon. The queue of issues is shared.
4. **An unknown process counts as alive.** When a machine dies, its issue waits until `health.hard_limit_s` has
   passed, or until its daemon is back. A second pipeline for the same issue would cost more than the wait.
5. **The contract runs on a real server** in `m3-postgres-e2e.yml`, beside the translated one.

## Consequences

- One database serves one repository. Queue entries name an issue by its number only.
- Machines need different host names.
- Worktrees, logs and caches stay on their machine, so a person approves a waiting run on the machine that ran it.
- The web dashboard shows the runs of all machines, but its buttons and the emergency brake stop only runs on its own.
- SQLite deployments keep their pools, signals and limits as they were.
