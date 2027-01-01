# 0087. A pull request that the steward changed is checked again

Status: accepted
Date: 2026-12-26
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0017](0017-pr-steward.md)

## Context

The merge rule wants a sealed receipt for exactly the commit that gets merged (ADR-0047). When the steward fixes
a red check, the pull request gets a new commit and the receipt is about the one before. So every such pull
request waited for a person, also when the fix was one sorted import. Of the 30 issues in the merge record of
2026-12-26, 4 merged with no help and 15 were merged by a person; #9222 and #9225 waited for this reason alone.

## Decision

1. **The checks run again, on the new commit.** When the steward ends green on a commit that has no receipt, the
   enabled `test`, `review`, `compound_quality` and `audit` stages run once more, and a new receipt is written and
   sealed. Nothing that was found out about the earlier commit counts.
2. **The merge rule is unchanged.** It is asked about the new commit, with the new receipt, its own size check
   and its own mutation score.
3. **Whatever goes wrong, a person decides.** A check that fails, a commit that moved, or a receipt that is
   blocked leaves the pull request open, with the reason in its comment. The steward stage does not fail for it.
4. **Some changes still always wait**, without a second check:
   - a fix round answered a review comment of a person: that person looks at the answer;
   - an agent found nothing to change for a review comment (#9456), whoever wrote it;
   - an agent resolved a conflict with the base (ADR-0049), or a check only passed when it was run again;
   - the steward was interrupted, so nobody knows what it was asked to change;
   - the template has no `test` and `review` stage, or the budget is spent.
5. **It costs nothing where it would not help**: too big a change, a high-risk path, or `auto_merge: false`.
6. `steward.recheck: false` in a template switches it off.

## Consequences

- More changes merge without a person. That is the purpose, and it is why the switch exists.
- A fix round costs one more test run and one more review.
- A comment on the pull request names the new commit, because its description is about the first one.
- When the base moves right before the merge (ADR-0049, point 5), the steward's work is not checked again, and the
  pull request waits, as before.
- `bun run factory red-check` plays it with a scripted model: a pull request whose first check is red. Before this
  change it ended waiting for a person; now it merges.
- How many more changes this merges is not known yet. The merge record will show it.
