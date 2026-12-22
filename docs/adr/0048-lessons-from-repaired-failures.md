# 0048. A lesson is a repair that made a failed check pass, and its effect is measured

Status: accepted
Date: 2026-12-22
Extends: [ADR-0010](0010-repository-lessons-and-governance-pack.md)

## Context

The pipeline stored the raw text of every failed run as a "lesson", budget stops and network errors
included, and never what fixed it. Equal failures were stored again each time. Lessons were found by issue
label only, not by what the task or the error said. Nothing recorded whether a run that got lessons did
better, and `shipwright memory ab-report` always printed that there was no experiment.

Two recent papers (read as abstracts only) point the same way. *Verified Experience* (arXiv 2612.07455)
keeps a lesson only when a failing check passes after an edit, and reports 10.6 and 12.0 points more solved
tasks with 22 to 23% fewer calls. *REM* (arXiv 2610.27377) gives short hints at the start and detail only
when the agent struggles, and reports 24.9% to 27.6% solved at 17% lower cost; plain summaries gained nothing.

## Decision

1. **A lesson needs a repair that was checked.** A check failed, an edit changed files, and the same check
   passed. The lesson holds the symptom (failed test names and the telling lines), what the agent said it
   changed, and the files. Both the build loop and the pipeline's self-heal produce them.
2. **Some failures teach nothing** and are not kept: budget, sign-in, network and missing tools; acceptance
   tests that wait for the feature; tests that already failed before the run; failures without a usable message.
3. **Lessons are found by similarity** to the failure being repaired, or else to the task: at most three,
   short at the start and with detail after a failure.
4. **Equal failures are one lesson.** A lesson whose failure came back at least twice, and more often than
   it was repaired, is no longer offered.
5. **The effect is measured.** One run in five that a lesson matches gets none. `shipwright memory ab-report`
   compares both groups and gives no verdict below 20 finished runs in each.
   `SHIPWRIGHT_RUN_LESSONS=always` gives lessons to every run and `off` stops reading and writing them.
6. **Lesson text is untrusted.** It comes from agents and tests, so it is cleaned, and dropped when it holds
   a secret or tries to instruct its reader. Later prompts get it as notes to check, not as rules.
7. **Learning never stops a run.** When its store fails, the run goes on and says so once.
8. **A new run on an issue is told how the last one failed**: the stage, the end of its output, and the last
   change that did not help. Every run gets this, also those without lessons. A success clears it, and a
   failure of the surroundings, such as a spent budget, does not replace it.

The log is an append-only journal stream for each repository, behind the durability ports (0005).

## Consequences

- A repository starts with no lessons. The old ones are hidden from `memory show`, not deleted.
- "The check passed after the edit" does not prove that the edit was the reason: a flaky test can produce a
  wrong lesson. Rule 4 retires it when the failure returns.
- One run in five does without help that it might have used. That is the price of knowing whether it helps.
- The similarity thresholds are set by hand and not yet tuned on real runs. No real-model run has measured a
  gain yet.
- `shipwright governance` lessons (0010) are written and approved by people and stay separate.
