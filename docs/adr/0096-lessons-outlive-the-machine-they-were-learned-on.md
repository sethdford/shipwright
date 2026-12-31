# 0096. Lessons outlive the machine they were learned on

Status: accepted
Date: 2026-12-31
Extends: [ADR-0048](0048-lessons-from-repaired-failures.md)

## Context

A run keeps its lessons in the durability database (0048). On GitHub each run has a new machine, and only
events, costs, the budget, the memory folder and the ledger are carried over on the state branch. The database
was deleted with the machine, so no run on GitHub ever knew what an earlier one had learned. The comparison of
runs with and without lessons needs 20 runs in each group, and could never get there.

## Decision

1. **`shipwright memory lessons save|load <folder>`** writes the log behind the lessons to files and reads it
   back. The pipeline workflow loads the lessons before a run and saves them after it, also when the run fails.
2. **One file for each run**, under `lessons/<owner>__<name>/` on the state branch. Runs at the same time write
   different files, so there is nothing to merge. Loading or saving twice changes nothing.
3. **The whole log is kept**, not only the repairs: which runs were offered a lesson, which went without, and how
   they ended. Without that the comparison starts again on every machine.
4. **A file is not trusted.** Each record is rebuilt from the fields that a run writes, must name this
   repository, and its text is screened again for secrets and instructions. What does not fit is left out and
   counted.
5. **Learning still never stops a run.** When loading or saving fails, the workflow warns and goes on.

## Consequences

- The state branch of a public repository is public, and so are its lessons: short error lines, what the agent
  said it changed, and file names. The same runs already show this in their logs and pull requests. What looks
  like a secret is never kept.
- Runs that are already over left no lessons behind. The comparison starts at zero.
- Two runs at the same time learn from each other only once both are over.
- Nothing here shows that lessons help. It makes it possible to find out.
