# 0091. A fixed fault restarts what it stopped

Status: accepted
Date: 2026-12-27
Extends: [ADR-0055](0055-the-run-retro-files-its-own-issues.md), [ADR-0089](0089-a-retry-goes-on-where-the-run-stopped.md)

## Context

The run retro files an issue for a cause in Shipwright that stopped runs, and the pipeline fixes it (ADR-0055).
There the loop ended. The issue that was stopped kept the label `shipwright-failed`, and nobody ran it again
until a person noticed that its cause was gone. The retro also looked only once a day, and could file a cause
again that had been fixed an hour before.

## Decision

1. **A retro issue that closes as completed starts the issue it stopped again.** The `restart` job of
   `shipwright-retro.yml` does it when GitHub reports the close, and every three hours for closes it did not
   report. The run goes on where it stopped when it was kept (ADR-0089), else a new one starts.
2. **Once for each fix.** A bot comment marks the start (`SHIPWRIGHT-RESTART: fix=<issue>`) and is written before
   it. The limit of 6 starts for each issue holds as well. A restarted run that fails is a new failure: the
   retro sees it, and only another fix starts the issue again.
3. **Only what the bot wrote counts**: the retro issue, its list of runs, and the results on the stopped issue. The
   last result must be a failure from before the fix. An issue that is closed, claimed, or held for another
   reason than giving up stays as it is.
4. **The gates decide, as for a retry.** A closed gate means that a later look tries again.
5. **The retro looks every three hours.** It still files at most 3 issues a day, and now none for a cause that was
   fixed after its last run, or that a person closed as not planned. A run that stopped because somebody closed
   its issue is no fault.
6. **Who approves the fix does not change.** The merge rule leaves nearly every change to Shipwright's own safety
   code to a person (ADR-0055, point 6). That approval is the only one the loop needs.
7. `SHIPWRIGHT_RETRO=off` stops all of it.

## Consequences

- A person who merges a fix does not have to remember what it was for.
- Closing a retro issue as completed without a fix starts the stopped issue once, for nothing. Close it as not
  planned instead.
- The goal is that 9 of 10 stops caused by Shipwright are repaired with only that approval. Retro issues, their
  fixes and the restart marks are the count; there are none yet.
