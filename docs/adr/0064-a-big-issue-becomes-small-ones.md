# 0064. A big issue becomes small ones

Status: accepted
Date: 2026-12-24
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0050](0050-a-run-waits-when-its-budget-is-spent.md)

## Context

A pull request over 150 lines or 6 files always waits for a person (ADR-0047), so the pipeline could finish
small issues alone and no big one. `shipwright decompose` could plan a split, but only as advice for one run,
which still ended in one large pull request. The older way to build subtasks in parallel does not help either:
every worker starts from the same base and has to pass all the acceptance tests.

## Decision

1. **Each piece is an issue of its own.** `decompose split` files the subtasks as issues, and each one goes
   through the whole pipeline: its own tests first, review, proof, pull request and merge rule. Nothing about
   the merge rule or its limits changes. The plan and each piece name those limits (150 lines in 6 files,
   tests included): the first real piece was not told them and came to 307 lines, two thirds of them tests.
   The acceptance tests go back to their writer once when they pass 75 lines. After that they are kept as
   they are, and the merge rule decides as usual. Since 2026-12-27 this holds for every issue, and the
   writer and the engineer are told the limits before they start: in 20 changes that the pipeline made two thirds
   of the lines were tests, and #9250 waited for a person because of 6 lines. Since 2026-12-28 they also hear
   which files make a change wait, and avoid them when the requirements can be met as well without: #9403 waited
   because its engineer put 13 lines into a new file of the shared kernel. The rule itself is as it was.
   Since 2026-12-31 added test lines no longer count, and tests go back at 200 lines instead of 75
   ([ADR-0097](0097-tests-do-not-count-toward-the-size-of-a-change.md)).
2. **One at a time.** `decompose advance` hands a piece to the pipeline when the one before it was closed as
   completed, so each is built on the merged work before it. When all are done it closes the big issue.
   `shipwright-dispatch.yml` calls it every 15 minutes.
3. **A person allows each split** with the label `split:ok`. Without it nothing is split. A piece is never
   split again.
4. **One budget for the whole issue: $36.** Planning counts as $1, and every run of every piece, retries
   included, at its recorded cost, or at $12 when nobody recorded it. A run starts only if a whole run budget
   ($12) still fits, so the total cannot pass $36 while each run keeps to its own. `decompose afford` is asked
   before every run that the bot starts. A run that a person starts is their answer to a spent budget.
5. **It stops rather than skips.** A piece that failed, was handed back, waits for a person, or was closed as
   not planned stops the split. The big issue says so once (`split:stuck`), and the split goes on by itself
   when the piece is closed as completed.
6. **GitHub holds the state**: labels, and a marker in the body of each piece. The label makes a piece, not
   the marker, which anybody can type. The big issue is marked last, so a split that broke off halfway has
   started nothing, and the next try closes what it left. The pieces pass the intake gate, and no more than 24
   may be open.

## Consequences

- A big issue can be finished without a person when each of its pieces can. One that touches high-risk files
  still waits at every such piece.
- A run that waits for a person now records its cost (`pipeline.waiting` in the event log).
- It is slower than one run: one pipeline run for each piece, and up to 15 minutes between them.
- Nobody checks the big issue as a whole after the last piece. The pieces' own criteria have to cover it.
- Main holds the finished pieces of a split that stopped. Each one is a working step by itself.
- On a computer with a daemon, somebody has to run `shipwright decompose advance`, by hand or on a timer.
