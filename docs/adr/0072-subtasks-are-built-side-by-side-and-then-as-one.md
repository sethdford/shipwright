# 0072. Subtasks are built side by side, and the whole goal is built after them

Status: accepted
Date: 2026-12-25
Changes: [ADR-0011](0011-patch-handoff-trust-boundary.md)

## Context

The build stage could give the subtasks of an issue to several workers. It never worked with real git: a patch
may land only on the commit it was made for, so after the first worker's patch every other one was refused. Tests
with fakes did not show it. Every worker also started from the base commit, so a subtask did not see the code it
depended on, and every worker had to pass the locked tests of the whole goal, which no single part can. The only
way in was a file that no document named.

## Decision

1. **`pipeline start --parallel` builds the subtasks that `shipwright decompose` kept for the issue.** It is off by
   default, because workers cost more than one build. Without kept subtasks the run says so and builds in one piece.
2. **Subtasks run in waves of at most four.** Those of one wave start from the same commit, each in a clone of its
   own. The next wave starts from what landed.
3. **A patch still lands only on the commit it was made for.** When another patch of the wave has landed, the work is
   carried over to a new clone at the new head, and exported and judged there again.
4. **A subtask never fails the stage.** One that fails, changes a locked test, leaves its paths or does not fit stays
   open, and so do the subtasks that need it.
5. **The normal build follows.** It gets the whole goal, what landed and what is open, and passes the locked tests,
   the critic and every gate as without subtasks. One share of the run's budget is kept for it.
6. **Hidden tests in `SHIPWRIGHT_HOLDOUT_DIR` judge every build**, not only one with subtasks.

## Consequences

- The factory scenario `parallel` proves it with real git, sandbox and pipeline: two workers side by side, a third
  on top of the first, one pull request.
- A change with several subtasks often passes the 150 lines or 6 files of the merge rule and then waits for a
  person. `decompose split` (ADR-0064) makes small pull requests instead.
- A worker's critic and tests run once more in the build that follows. Parallel builds save time, not money.
