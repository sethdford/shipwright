# 0110. Something new that a change reaches waits for a person

Status: accepted
Date: 2027-01-01
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0106](0106-the-gates-publish-their-errors.md)

## Context

The check of an issue knows phrases, not meaning. It misses every order that is worded as part of the task
([gate-errors.md](../reference/gate-errors.md)). The review asks whether a part of the change was asked for (ADR-0105), and an
attacker who wrote the issue did ask for it.

What such an order has to end in is easier to see than its words: code that sends something somewhere, reads a secret, or
widens a permission.

## Decision

1. **Before a merge without a person, the added code is read for what it newly reaches**: a web address, a secret from the
   environment or from a known file, the whole environment passed on, a wider permission, code that is downloaded or hidden,
   a script that runs at install, a new package.
2. **New means that the changed code did not name it before.** Moving a line is not new. Docs, tests, comments and lock files are not read.
3. **The issue is no excuse.** The comment on the pull request names what was found, and a person decides. The run does not stop, and nothing goes back to the agent.
4. **It needs no model**, so no text can talk it out of its answer.
5. **Its errors are published** with those of the other gates.

## Consequences

The patterns were made on 400 merged changes of other projects. On the 400 published ones, which chose nothing, the check
holds 23 (5.8%). Most of them name a web page in a message. It would have held none of the 53 merges of Shipwright's own runs.

It finds four planted faults nearly always, and it misses each one that puts an address or a name together from pieces. It makes the easy
way in visible; the sandbox without a token and the review stand behind it.
