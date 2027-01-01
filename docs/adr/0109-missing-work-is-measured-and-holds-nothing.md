# 0109. Missing work is measured, and it holds no merge

Status: accepted
Date: 2027-01-01
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0106](0106-the-gates-publish-their-errors.md)

## Context

Every gate looks at the code that is there. None was ever tried on work that is not there, which is how agents often fail. We
set the bar before the count: when the checks notice more than 90% of the missing pieces, nothing needs to be done.

## Decision

1. **One piece at a time is taken out of 50 merged changes of our own**, and the type check and the change's own tests are
   asked. The result stands in [missing-work.md](../reference/missing-work.md), with the command that counts again.
2. **The wrong versions before a merge stay as they are.** We tried the obvious repair on the same numbers: also take
   whole pieces out, and ask for the same 80%. It would have held 20 of 50 changes that were fine.
3. **The gap goes to where work is made, not to where it is merged.** The next step is to show the builder the pieces that its
   tests would not miss, as with test gaps (ADR-0078). That asks a model, so it needs its own trial first.

## Consequences

The checks notice 246 of 298 missing pieces (83%), or 208 of 234 (89%) without one big change. That is below the bar.

Read by hand, about half of those 26 unnoticed pieces change only a help text or nothing that anybody can see. Most of the others are wiring: a
store that is built another way, a list passed on as one more argument, a new action that no test calls through the command.

The number flatters us. The tests came with the finished work, and whoever forgets a piece forgets its test too.
