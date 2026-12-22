# 0050. A run waits for a person when it has spent its planned budget

Status: accepted
Date: 2026-12-22
Extends: [ADR-0014](0014-adaptive-compute-router.md)

## Context

Every run plans a budget from the size of its task: $2 for the smallest and $50 for the largest, or the
amount of an applied route. The plan printed it as "Budget Cap", but nothing enforced it. Only the daily
budget stopped a run, so one bad run could use up the whole day.

## Decision

1. **The check comes before each agent stage** (plan, design, build, review, steward), next to the daily
   budget check. A stage that has started is not cut off, so a run can end above its budget by one stage.
2. **A spent budget is not a failure.** The run waits, as for any approval. It says on the issue what it
   spent and how to go on.
3. **One approval adds the planned amount once.** `shipwright pipeline approve <stage>` names the stage where
   the run waits. When that is spent too, the run asks again.
4. **All attempts of one run count together**, also after `pipeline resume`. A new run starts at zero.
5. **`--skip-gates` does not answer for a person**, as for a merge
   ([ADR-0047](0047-merge-follows-the-proved-rule.md)).

## Consequences

- A long run can stop at night and wait until morning. That was the owner's choice over a warning.
- The daily budget still applies, and an approval does not raise it.
- A daemon's retry is a new run with a new budget. The retry cap and the daily budget limit that.
