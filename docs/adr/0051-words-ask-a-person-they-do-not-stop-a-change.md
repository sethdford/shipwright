# 0051. A finding that only compares words asks a person, it does not stop a change

Status: accepted; decision 2 superseded for the merge stage by [ADR-0075](0075-word-questions-do-not-hold-a-merge.md)
Date: 2026-12-22
Extends: [ADR-0037](0037-proof-carrying-causal-singularity-v12.md), [ADR-0047](0047-merge-follows-the-proved-rule.md)

## Context

The satisficing check looks for words in the request, such as "commit" or "create", and for words in the
change, such as "rollback" or "dedup". Without a match it stopped the pull request. It also read the
agent's own plan. The first full runs with the real model failed on it every time: each plan says "commit" and
"write tests", and a function that compares two numbers has nothing to roll back. Retries failed alike.

## Decision

1. **The check reads what was asked** (title and issue), not the agent's plan.
2. **A missing word is a question for a person.** The pull request opens. The merge stage does not merge it
   by itself, and its comment asks the question, for example what happens when a step fails halfway.
3. **Hardcoded examples still stop the change.** That finding is in the code, not in the wording.
4. The other pre-PR checks (destructive commands, protected paths, information flow) stay as they are.

## Consequences

- An issue that says "create" or "batch" gets a pull request that waits, unless the code shows the guard.
- Nothing merges by itself that did not before with the same request, except when only the plan had the word.
- The scripted model of the factory run now writes such a plan, so the old behavior would fail there.
