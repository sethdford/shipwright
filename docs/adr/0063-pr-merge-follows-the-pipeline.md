# 0063. `pr merge` follows the pipeline's own merge rule

Status: accepted
Date: 2026-12-24
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md)

## Context

`shipwright pr merge` and `shipwright pr patrol` were a second way to merge. They looked at checks, conflicts
and reviews, but never asked the proved rule, so they could merge a pull request that the pipeline leaves for
a person. They carried on when the commit or its checks were unknown, and did not pin the commit. They also
worked out a risk tier and stale approvals, printed them, and decided nothing with them. And they read only commit
statuses, so a pull request with check runs alone, which is what GitHub Actions makes, was always "failing".

## Decision

1. **The pipeline's decision counts.** Each decision of the `merge` stage is in the run's journal, with the pull
   request and the commit (0047). `pr merge` merges only when the newest decision about the current commit is a
   yes. A no is shown with its reasons.
2. **No decision is a no.** That covers a pull request that no run opened, a new commit, and a run whose journal is on another
   machine. A person merges those on GitHub.
3. **A mark approves nothing.** The marks on a pull request only say which journals to read.
4. **Exactly the judged commit is merged**, and only while every check is green, nothing conflicts and no review
   asks for changes.
5. The switch `pr_lifecycle.auto_merge_enabled` stays, and stays off by default. The risk tier is gone.

## Consequences

- `pr merge` now mostly finishes a merge that the pipeline was allowed to make but could not, such as when GitHub
  did not answer.
- `pr patrol` leaves every other pull request open.
