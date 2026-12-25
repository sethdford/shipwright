# 0069. One size for one issue

Status: accepted
Date: 2026-12-25

## Context

Seven places decided how big an issue is, each with its own word list: the router, `triage`, `pm`, `intelligence`, the
daemon's queue, `pipeline-composer`, and `triage team` through a call to `recruit`. Three of them also scored risk. They
disagreed about the same issue, and some answers were wrong for everyone:

- `triage` called an issue a bug whenever its text had the word "issue" in it.
- `intelligence` printed ten times the size as the risk score, and a cost of 45 cents per point that nobody measured.
- `pm` knew two sizes, and derived hours and files from them.
- The words "author", "trace" and "block" counted as risks, because they contain "auth", "race" and "lock".
- `triage label` wrote `complexity:simple`. The team planner read the "complex" in it and planned a large team with a
  $25 budget. The daemon did not know the `priority:high` that the same command wrote.

Only the router's score was ever compared with merged work (ADR-0060).

## Decision

`assessIssue` in the intelligence context is the one answer. It gives the tier on every scale that a command prints
(`xs` to `xl`, `trivial` to `epic`, 1 to 10), the kind, the risk, the route and the reasons.

- The size is the router's score. An issue that says nothing about itself is medium everywhere, not only in the router.
- Risk is separate from size (`issue-risk.ts`). A risky issue gets the template with every check and keeps its size.
- `triage`, `pm`, `intelligence` and the daemon's queue ask `assessIssue`. `pipeline-composer` reads the size that it
  is given, in any of these scales.
- The labels that `triage` writes mean the same to the router, so labelling an issue does not change its size.
- `predict-cost` answers with what finished runs of that size cost. With no such runs it says `null`.

The team planner still follows a person's labels, such as `security` or `epic`. A `complexity:` label is a size that
`triage` wrote, so it cannot raise a run's budget: the owner's limit from ADR-0060 holds for the router's answer however
it reaches the planner.

`src/testing/one-sizer.test.ts` runs the commands on the same issues and compares their answers.

## Consequences

- `pm` prints `effort`, `files_named`, `template` and `model` instead of `file_scope`, `estimated_effort_hours` and
  `estimated_files_affected`, which were constants.
- `intelligence analyze` no longer prints a cost. It prints the reasons for the size.
- `triage team` recommends the templates that the router uses. It no longer offers `fast`, which has no review.
- `decompose` keeps its own judgement: it asks a model whether an issue must be split, which is another question.
- A new command that needs a size calls `assessIssue`. A second word list is a bug.
