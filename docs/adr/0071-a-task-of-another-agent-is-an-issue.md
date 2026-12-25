# 0071. A task of another agent is an issue

Status: accepted · Date: 2026-12-25

## Context

[ADR-0024](0024-a2a-v1-protocol-and-model-roi.md) gave the dashboard `POST /a2a`. A task for the
pipeline was answered with `submitted` and "queued: true", but nothing was queued: the task lived in
the memory of the dashboard, `tasks/cancel` changed a word in it, and `tasks/sendSubscribe` streamed
states that no run had. The agent card listed eight skills, of which one gave a real answer.

## Decision

1. **A task becomes a GitHub issue** with the daemon's watch label. The daemon builds it like any
   other issue, with the same gates, limits and merge rule. There is no second way to start a run.
2. **`shipwright a2a task accept|show|cancel`** does the work; the dashboard only speaks the protocol.
   The journal keeps which task is which issue. The same task id again is the same task.
3. **The state is read, never kept**: from the runs and from the issue. `input-required` means that
   the run waits for a person, and the pull request is an artifact of the task.
4. **A task is canceled only before a run begins**: its issue is closed. After that the answer is
   `-32002`, because stopping a run is a person's decision.
5. **What cannot be done is refused**: an unknown skill, a second open issue for the same thing, more
   than 10 open tasks, and a budget below the $12 that a run may cost (ADR-0060).
6. **The card lists what `POST /a2a` answers**: `autonomous-pipeline`, `spec-check` and `model-roi`.
   Mutation testing, differential checks, redteam and attestation are gates of the pipeline.
7. **On a dashboard with sign-in an agent needs a token of its own**, `SHIPWRIGHT_A2A_ACCEPT_TOKEN`. It
   opens `POST /a2a` and the agent card and nothing else. While it is unset, no agent gets in.

## Consequences

- An agent can hand over work and follow it to the merged pull request with
  `shipwright a2a stream`. `bun run factory a2a` proves this with a real daemon and dashboard.
- The text of a task is untrusted, and it passes the same checks as any issue text.
- The repository needs the watch label, as for any issue; without it the task is refused.
