# 0049. The steward resolves a conflict with the base branch, and runs start from the current base

Status: accepted
Date: 2026-12-22
Extends: [ADR-0017](0017-pr-steward.md), [ADR-0011](0011-patch-handoff-trust-boundary.md)

## Context

When two issues ran at the same time and changed the same lines, the second pull request conflicted as soon
as the first was merged. GitHub starts no pull request checks on such a PR, so the steward waited for
nothing or called it green, `merge` failed with "not mergeable", and the daemon tried again: on the same
branch, from the same old base, for the price of another build. It could never merge.

The daemon also made every checkout from its local base branch and never fetched. On a machine where nobody
pulls, each issue started from older code than the last, which makes such conflicts likely.

## Decision

1. **A conflict is the steward's first task.** The reader reports GitHub's `dirty` state, and the policy
   answers `merge-base` before anything else. It counts as a fix round, within `max_rounds`.
2. **The merge happens in git objects.** `git merge-tree` merges the fetched base into the PR head. No branch
   moves and the checkout does not change. A clean merge is pushed as it is.
3. **An agent resolves the marked files through the patch handoff.** The half-merged tree gets its own
   throwaway checkout. The agent works in a disposable clone of that, and only a judged patch comes back.
   The result becomes one merge commit of the PR head and the base, so no pushed commit holds a marker.
4. **It fails closed.** A marker that is left, an empty or refused patch, a binary file, or a file that one
   side deleted stops the stage. The PR and the branch stay as they were, for a person.
5. **`merge` goes back to the steward once** when the base moved after its last look. An approval was for the
   commit before, so it does not carry over, and the receipt is for another commit, so a person merges
   (ADR-0047).
6. **Runs start from the current base.** The daemon fetches first. A local base that is behind `origin` is
   replaced by `origin`'s copy, also where a change is compared with its base. A local base with commits of
   its own is kept. A branch left by an earlier run gets the new commits of the base when they merge cleanly.
   When they conflict, the build stage resolves that before it builds, the same way as the steward.
7. **"Not known yet" is asked again.** After the base moved, GitHub needs a moment to work out whether a PR
   can merge, and says `unknown` until then. The reader asks up to 6 times, 3 seconds apart, and then
   answers "no conflict".

`shipwright steward inspect` has no way to merge, so it answers `stop` for a conflicting PR that has nothing
else to fix. Before, it answered `done`.

8. **The changelog never conflicts in this repository** (since 2026-12-31). `.gitattributes` tells git to keep
   the lines of both sides. #9405 waited for a person because an agent had to do exactly that.

## Consequences

- Two issues that change the same lines both end in a PR that can be merged.
- A PR with a resolved conflict always waits for a person, also after ADR-0087.
  The merge commit says that an agent resolved it, so a later run of the same branch waits too.
- The daemon needs network access to `origin` for an up-to-date start. Without it, it uses what it has.
- Two changes that merge cleanly but break each other are not found here: CI on the merged result does that.
