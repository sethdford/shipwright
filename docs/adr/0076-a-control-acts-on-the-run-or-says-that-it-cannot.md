# 0076. A control acts on the run, or says that it cannot

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0065](0065-the-dashboard-asks-shipwright.md)
Corrects: the rollback and mitigation claims of [ADR-0026](0026-multi-model-mcp-sigstore-microvm.md) and
[ADR-0027](0027-v5-formal-proofs-autonomous-sre-immune-merge-train.md)

## Context

The dashboard had an Approve and a Reject button that wrote a file which no run reads, and the list of runs that wait
was filled by nobody, so the buttons never showed. The Frontier page had Approve, Request Changes, Rollback Canary and
Kill Switch; each only added a line to a log. An alert was called `mitigated` and a canary `rollback_triggered` although
nothing was done. A run that was aborted on the dashboard looked like a crash to the daemon, which started it again.

## Decision

1. **A person answers a run by the number of its issue.** `pipeline approve --issue N`, `pipeline reject --issue N "why"`
   and `pipeline message --issue N "what to change"` find the run and send it durable signals. The dashboard's buttons
   call these commands, so they can do nothing that the command line can't.
2. **An answer is for what the person saw.** An approval that names another stage than the one where the run waits is
   refused. A change request to a run that waits, also with its pull request open, builds, tests and reviews again; an
   approval from before that no longer counts.
3. **A stop by a person is not a failure.** The run ends, the daemon does not retry it, it does not count toward the
   pause after failures in a row, and the issue says who can start it again and how. Its pull request stays open.
4. **A control that can't do what it says answers so.** Shipwright does not run anybody's canary, so Rollback Canary
   records the wish and says that nothing was rolled back. An alert is `open`, with a suggestion. The kill switch is the
   emergency brake.
5. **An alert can become work, when the operator wants that.** With `SHIPWRIGHT_SRE_ISSUES=on`, a P0 or P1 alert is
   filed once as an issue for the daemon, through the intake checks and limits of ADR-0071. It is off by default,
   because it spends money without a person.

## Consequences

- An approval on the dashboard needs a daemon, or a person who runs `pipeline resume`, to go on.
- The answers of `POST /api/sre/trigger` and `POST /api/otlp/v1/traces` changed: `status` is `open` or
  `rollback_suggested`, and `fix` replaces `remediationQueued`.
- Runs on GitHub Actions still wait for the command in their comment (ADR-0057): their machine is gone.
- The factory scenarios `dashboard-answers`, `dashboard-rejects` and `dashboard-aborts` prove it with a real daemon and
  dashboard.
