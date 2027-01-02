# 0108. The right to merge alone is earned, and a bad merge takes it away

Status: accepted
Date: 2027-01-01
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0056](0056-the-merge-record-counts-every-try.md)

## Context

The merge rule asks whether this change has its evidence. It never asked how the earlier ones turned out: a merge that was
reverted the next day changed nothing for the one after it. "Merged" was also the last thing that the record said about a
change, so nobody could say how many of the merges without a person stayed good.

Studies of other repositories give the sizes. In December 2026 about 14% of the pull requests of agents were reverted or repaired within
28 days, three in four of those within 72 hours, and size explained most of it.

## Decision

1. **Every merge is followed for 28 days.** The record reads git: it is bad when it was reverted, or when a change within 14
   days was mostly a rewrite of its code. "Mostly" means at least 2 of its lines, and at least half of what that change did.
   Without such a sign a merge is clean after 3 days. Until then it counts for nothing.
2. **A person has the last word.** The label `merge:bad` or `merge:fine` on the merged pull request beats what git shows.
   Later changes that rewrote some of its lines are listed for that purpose.
3. **A kind of change earns the right.** The kinds are docs, tests, code up to 50 lines, and more code than that. Five clean
   merges give the right, whoever pressed the button. They speak for the less risky kinds too.
4. **One bad merge takes the right away from its kind** until five clean ones came after it.
5. **A new model starts from zero.** What another model merged says nothing about this one. A new version of Shipwright
   does not: there are several a day, so nothing would ever be earned.
6. **The rule can only refuse.** It is asked beside the proved rule of ADR-0046 and never instead of it. A record that is
   unreadable or older than 7 days is a refusal. Shipwright's own pipeline also refuses without a record
   (`SHIPWRIGHT_MERGE_RIGHT=required`). Elsewhere a missing record changes nothing, and the run says so.
7. **The record publishes the share of bad ones** among the merges without a person, with the highest share that the count still allows (Clopper and Pearson, 95%, one side).

## Consequences

Counted on 2027-01-01, the record follows 54 merges, 23 of them without a person. 17 of the 23 are old enough to judge and none is bad,
so at most 17% are. It takes 59 clean ones to say "below 5%".

The rule was played again over those 23 merges, with what was known at each moment. It would have left 18 of them to a
person, and none of the 18 turned out bad. That is the price: after a new model, a person merges for some days. Today docs, tests and small code changes have the right; larger code
changes have 2 of their 5.

**What it misses.** Read by hand, 3 of the 31 merges by a person look corrected later (#9223, #9263, #9301), and the automatic sign found
none of them: fixes arrive here inside large changes. So the published share is a lower bound until a person has looked through the list.
