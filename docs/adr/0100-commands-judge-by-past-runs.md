# 0100. Commands judge by what earlier runs did, and one trial at a time proves a change

Status: accepted
Date: 2026-12-31
Extends: [ADR-0055](0055-the-run-retro-files-its-own-issues.md), [ADR-0081](0081-learning-reads-the-run-history.md)

## Context

Six commands sounded clever and were not. `predict` counted words, `vitals` added four numbers with made-up weights,
`model-route` asked for results that nobody recorded, `optimize` gave weights to templates from three runs, `retro actions`
printed the same advice each time, and `db` looked after a database that no run writes to.

They could not do better: a run on GitHub ends with its machine. Its last event said whether it shipped, and nothing about
which stage took the time, what it cost or which model did it. A run that was cancelled or timed out left no trace at all,
so 27 of the 59 runs that failed in the last weeks were missing.

## Decision

1. **The last event of a run tells its stages.** `pipeline.completed` carries a `timeline` (stage, passed, seconds, cost,
   model), the template and the team. On GitHub, `run-outcome.sh` adds the size that the triage gave, and writes
   `pipeline.stopped` for a run that was cut off. The state branch keeps these events.
2. **One reader.** `src/shared/kernel/past-runs.ts` says what an ended run is and whether it shipped. A pull request that
   waits for a person shipped. A closed issue, a goal that was already met, and an outage of the account or the network
   count for neither side.
3. **Every chance is counted, with its interval, and says when it knows too little.** Under ten ended runs there is no
   judgement. Only recent runs count, because older ones were made by an older Shipwright.
   - `predict risk`: how often recent runs of this size and this try shipped.
   - `vitals`: what became of earlier runs that were in the same stage for as long. `abort` needs five such runs, and means
     that going on costs more time for each run that ships than starting again. It is advice; nothing stops a run.
   - `retro actions`: each cause by the time it will probably cost in the next 20 runs. A cause that stayed away longer than
     luck allows is listed as probably gone.
4. **Past runs show where to look; only a trial proves.** Runs were not given their settings by chance. So `optimize`
   compares settings and proposes one trial: a cheaper model for the stage that takes the most money. A person starts it by
   committing `.shipwright/trial.json`. Every second run then uses that model. There is no verdict before both sides have
   all their runs, and what checks the work is never on trial.
5. **`model-route` leaves its default only for a record**: ten runs on each side, and the other model ships more often, or
   costs less and is at most 20 points worse at the lower end of the 95% interval.
6. **`db` looks after the store that runs use** (ADR-0005). It finds damage, runs that fell silent (by how long runs are
   usually silent) and unconfirmed GitHub writes. A cleanup shows first, and never deletes how a run went.

## What was measured

109 runs of this repository were rebuilt from their GitHub logs, and each was judged only by runs that had ended before.
A Brier score is the mean squared error of a chance: lower is better.

| Command | Old | Always the usual rate | New |
| --- | --- | --- | --- |
| `predict risk`, 93 runs, Brier | 0.311 | 0.128 | 0.117 |
| `vitals`, 814 moments in 103 runs, Brier | not possible | 0.143 | 0.127 |
| `retro actions`, minutes that the first cause then cost in 20 runs | names no cause | 88 (the newest) | 110, of at most 125 |

- `vitals` would have advised to end 15 runs. 14 of them did fail, after 342 more minutes in all.
- Of the causes called probably gone, 10 of 60 came back within 20 runs.
- `optimize` and `model-route` have no real runs to be scored on yet, because the model was never written down. In a
  simulation a model that ships 60% of the time instead of 80% is adopted by a trial in 3 of 100 cases.

## Consequences

- Most of the gain of `predict` over its old form comes from knowing the usual rate. What it adds to that is small.
- The rules were chosen on the same 109 runs, so expect a little less on new ones.
- The first ten runs of a repository get no judgement. That is said, not hidden.
- `VITALS_WEIGHT_*`, `optimize analyze-outcome` and the saved template weights are gone: nothing reads them.
- `optimize` never changes a setting by itself.
- No command here asks a model. One that reads the issue may judge better; that would cost money and needs a comparison.
