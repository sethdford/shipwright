# 0062. A run that the queue started asks for its own retry

Status: accepted
Date: 2026-12-24
Extends: [ADR-0007](0007-safety-controls.md)

## Context

`shipwright-auto-retry.yml` starts when GitHub reports that a pipeline run has ended. GitHub sends no such
event for a run that was started with the built-in token, and that is how the queue and auto-retry itself
start runs. So a failed run from the queue was never retried (#357, #119), and neither was a failed retry.
Only runs that a person started by hand were.

A cancelled run was retried as "bad luck". That is right when the watchdog cancelled a silent run. When a
person stops a run, a retry starts it again.

## Decision

1. **The run asks.** The last job of `shipwright-pipeline.yml`, `ask-for-retry`, starts auto-retry with the
   run's id when a job failed or was cancelled and the bot started the run. It may start workflows and has no
   other right. Runs that a person started still have GitHub's event.
2. **The request names a run and nothing more.** Auto-retry reads from GitHub whether that is a pipeline run,
   whether it has ended and how. If it can't, it does not retry.
3. **One retry for each failed run.** The `SHIPWRIGHT-FAILED-RUN` marker of the retry comment is checked first.
4. **Only the watchdog's cancel is retried** (`SHIPWRIGHT-WATCHDOG-CANCEL`). A run that somebody stopped stays
   stopped, however it was started.
5. **A spent budget is not retried.** A run that failed because its budget was used up waits for a person
   ([ADR-0050](0050-a-run-waits-when-its-budget-is-spent.md)). A retry would start with the full budget again.
6. **All limits stay:** at most 3 retries for an issue, held labels, the classifier, the backoff and the safety
   gates (pause, breaker, daily budget, open reviews, fix loop).

## Consequences

- Failed runs from the queue use more of the Claude plan: up to three more runs for an issue, each with the
  usual budget of a run.
- If GitHub cancels a run for another reason, such as its time limit, a person has to start it again.
- `shipwright-regression.yml` has the same gap and is not changed here.
