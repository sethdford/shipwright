# 0079. Daemons of several repositories share a store, each under its repository's name

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0067](0067-shared-postgres-really-shares-the-state.md)

## Context

`shipwright fleet start` starts a daemon for each repository. All of them used one process file and one lock in
`~/.shipwright`, so only the first one ran and the others ended at once with "Daemon already running". Had they run, they
would have mixed up their work: the queue, the run, the order to stop, the checkout and the log of an issue were named by
its number alone, and every repository has an issue #1.

## Decision

1. **`daemon --repo owner/name` works for one repository next to others.** `fleet start` starts each daemon so. Its
   process file, lock, logs and checkouts are in folders with the name of the repository.
2. **One wrapper around the store adds the name** (`repoScoped`). The code of the daemon stays as it was: it asks for
   `issue-5`, and the store is asked for `issue-5#owner/name`. The daemons' events stay in one stream, where each says its
   repository, so `status`, the dashboard and the metrics see them all, and a daemon reads only its own.
3. **What is about the person's account or computer stays shared:** the daily budget, the emergency brake and the pause
   after Claude's usage limit.
4. **A daemon without `--repo` keeps its old names.** An update then loses no run that waits for a person.
   Each item it queues says which repository it is from, and a daemon of another repository does not build it.
5. **One daemon per checkout.** A lock in the `.git` folder refuses a second one, whatever each calls its queue.
6. **A person names the repository when it is not clear:** `pipeline approve --issue owner/name#5`. Inside the
   repository's folder the number is enough.

## Consequences

- `max_parallel` counts per repository. A limit across all of them needs one daemon that works for several repositories.
- The factory scenario `fleet` builds issue #1 of two repositories at the same time. The version before fails it.
