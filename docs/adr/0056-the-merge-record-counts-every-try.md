# 0056. The merge record counts every try

Status: accepted
Date: 2026-12-23

## Context

"Shipwright takes an issue to a merged PR with no help" is a claim people should be able to check. A list of
successes does not do that: it hides the tries that failed. Run outcomes were spread over bot comments, the
event log and the PRs, and nobody could say how many issues had been tried.

## Decision

1. **One public record.** `tools/record/run.ts` writes `record/merge-record.json` and `record/README.md` on the
   `shipwright-data` branch, and the website shows the same file. `shipwright-record.yml` rebuilds it after each
   pipeline run and once a day. GitHub announces no end of a run that the dispatcher started with the built-in
   token, so the workflow also looks once an hour, and counts again when a run has ended since.
2. **It is made from public data.** GitHub's list of pipeline runs decides what was tried, so a run cannot be
   left out. Bot comments, PRs and the shared event log only explain it. A read that fails stops the job and
   leaves the last record in place.
3. **The unit is the issue, not the run.** Every issue with a pipeline run since 2026-11-26, when the rebuilt CI
   pipeline first ran, counts once in the denominator, whatever stopped it: the change, a bug in Shipwright, the
   model account or triage. Only two things are left out: runs that found their issue closed, and issues whose
   run is still going.
   A big issue that the pipeline works off as several small ones (label `split:piece`) is one issue here. It did
   no better than its worst piece, and it is still running while pieces are left to do. If a run of the whole
   issue had stopped before, the split counts as a restart by a person.
4. **"Merged with no help" needs all of this:** the run says it merged the PR; GitHub shows the merge inside that
   run; every commit on the PR is the pipeline's; and no person restarted the pipeline after it stopped.
   Who chose the issue and started the first run does not matter. Auto-retry is the pipeline's own work.
5. **Harder issues are counted apart**, with the label `record:harder`, and only when the label was there before
   the first run, so a bad result cannot be moved out of the main rate.
6. **A fresh set is also shown on its own.** Old rows describe an older Shipwright, so 20 new issues, labelled
   `record:fresh` before their first run, get their own row. They stay in the main rate as well. Membership is
   read from the issue's history, so taking the label off later does not take a bad result out of the set.
7. **A paced queue feeds it.** `shipwright-feed.yml` gives the pipeline the oldest open issue labelled
   `record:queue`, at most two a day and one at a time. Queued issues of the fresh set follow each other without
   waiting for those two times; the $25 daily budget of the safety gates sets their pace. The queue rests while a run is going and for 24 hours after the
   model account stopped a run. The repository variable `SHIPWRIGHT_FEED=off` stops it. The dispatcher's safety
   gates and the merge rule ([ADR-0047](0047-merge-follows-the-proved-rule.md)) still decide what starts and
   what merges.

## Consequences

- The first count is 2 of 19. The number starts low and includes the weeks when the pipeline itself was broken.
- Few tries say little, so each rate comes with its 95% interval (Wilson).
- Queued issues are picked to be small enough for the merge rule. The rate is about that kind of work, and the
  page says so.
- GitHub shows the same account for a merge by the pipeline and one by the maintainer, because the pipeline's
  push token is the maintainer's. That is why the run's own word and the time of the merge are both needed.
- Fixing Shipwright between two runs of an issue is help too: a person then restarts the run, and it no longer
  counts as merged with no help.
