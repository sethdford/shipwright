# 0098. A thin build, with every check outside it

Status: accepted
Date: 2026-12-31
Extends: [ADR-0011](0011-patch-handoff-trust-boundary.md), [ADR-0093](0093-a-public-benchmark-with-its-rules-written-first.md)

## Context

In the first pilot of the public benchmark plain Claude Code solved 8 of 10 tasks for about $1.10 a try, and
Shipwright 1 of 10 for about $6. Most of Shipwright's tries were stopped by its own machinery. The build loop,
the plan, the locked tests, the critic and the reviews were each added for a reason, but nothing measured whether
any of them makes a result better than one good session would. A model that works for an hour by itself needs less
steering than the ones those parts were written for.

## Decision

1. **A build can be thin.** With `thin: true` in the build stage's config, one agent gets the task and works in
   the disposable clone until it is done. There is no loop, no brief, no subtasks and no tournament. It gets the
   issue, what people wrote to the run, lessons, the paths it may not change, and after a failed check what that
   check said.
2. **What makes a change safe stays, outside the session.** The agent has the same sandbox and tools, no token,
   and its work crosses over only as a judged patch (0011). The loop looked for secrets and mass deletion in each
   round. A thin build looks once, in the whole patch, before it lands.
3. **An agent that ran out of time, turns or money hands in what it has.** The tests decide what it is worth.
4. **The template `thin`** runs intake, build, test, review, pr and steward. It has no merge stage, so a person
   merges.
5. **The benchmark can add one stage at a time.** The arms `shipwright-thin`, `shipwright-thin-review`,
   `shipwright-thin-locked` and `shipwright-thin-attack` differ by one stage each. They always hand in their change, as plain Claude Code does,
   and say separately whether they vouch for it. So two questions get separate answers: is the change as good, and
   is Shipwright's word on it worth anything.
6. **A stage earns its place by a measurement.** The default template does not change before the arms were played.

## Consequences

- Playing the template showed that `fast` and `hotfix` could never open a pull request: a change that no
  reviewer approved is not pushed ([0037](0037-proof-carrying-causal-singularity-v12.md)), and both had the review switched off. They have it now, and a test holds every
  template that opens pull requests to it.
- Without locked tests, a wrong change that comes without a test is stopped only by the reviewer. Such a rehearsal
  reached a pull request, with a scripted reviewer that approves everything. The arm `shipwright-thin-locked` shows
  what the locked tests are worth against that.
- The rules of the measured comparison are untouched. The arms play only on tasks of July.
- Nothing here shows that thin is better. That takes runs with a real model, which cost money.
