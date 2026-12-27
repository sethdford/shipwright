# 0089. A retry goes on where the run stopped

Status: accepted
Date: 2026-12-27
Extends: [ADR-0057](0057-a-waiting-ci-run-outlives-its-machine.md), [ADR-0062](0062-a-queued-run-asks-for-its-retry.md), [ADR-0087](0087-a-pull-request-that-the-steward-changed-is-checked-again.md)

## Context

On GitHub Actions a retry was a new run from the base branch. When the first run had already opened its pull
request, the branch on GitHub held commits that the new run did not have. It planned, built and tested everything
again, and then its push was refused, every time (run 51989960799 for #9249, and #119 before it). Shipwright does
not force-push. So no retry after the `pr` stage could ever succeed.

Auto-retry also named the wrong cause. It took the last line with "fail" in the log, and that was the name of
the job that asks for the retry. So any second failure looked like the first one repeated. And a retry for an
issue that somebody had closed ended as an escalation about a bad issue.

## Decision

1. **The workflow also keeps a failed run whose `pr` stage is complete**, in the same artifact as a run that
   waits. A run that failed earlier has nothing on GitHub to clash with, and starts again as before.
2. **Auto-retry starts the workflow with `resume_run=<run id>`** when the failed run kept itself on the same
   branch. The stage that failed runs again, and what comes after it.
3. **It approves nothing.** `resume_run` takes only a failed run, `approve_run` only one that waits. The run keeps
   its budget and what it has spent. The gates and the limit of 3 retries are the same.
4. **The run goes on with the Shipwright of today.** The restored branch holds the code of the time when it
   started, so the workflow keeps its own checkout beside it and runs that one.
5. **A steward pass that stops writes down what the merge rule needs**: the commit where it stopped, the checks
   that passed by chance, and whether a person asked for a change. The next pass can then have the changes of both
   checked again (ADR-0087). Without that note, a person still decides.
6. **The cause is what the pipeline said** ("Stage steward failed: ..."), from the failed steps only. A closed
   issue gets no retry, no comment and no label.

## Consequences

- A retry after the pull request costs one stage, not a whole run.
- `bun run factory:carry` plays it: the steward gives up on a red check, the machine is deleted, and another one
  repairs and merges the same pull request.
- When a person pushes to the branch in between, the steward stops, as it does within one run.
- A run on another branch than the default one is not taken up, because auto-retry starts runs only there.
