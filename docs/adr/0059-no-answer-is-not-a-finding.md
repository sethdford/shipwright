# 0059. A check that gives no answer is asked again, not sent to the engineer

Status: accepted
Date: 2026-12-23

## Context

The probe critic and the reviewers fail closed: without an explicit verdict a change is not accepted. That is right, but
the missing answer was then treated as a finding. The engineer was sent back with nothing to repair, and after two such
rounds the circuit breaker ended the run.

The logs of the 17 issues that did not merge by themselves show how much that cost. It stopped or delayed five of them
(#9205, #9225, #9230, #9236 and #4566), more than any other cause. In all logged December runs every rejection by the
probe critic was a missing verdict. It never once rejected a change for a defect.

One reason for the missing answers: the critic works in a fresh git worktree, which has no installed packages, and was
told to run the project's tests there within ten minutes, although the loop had just run them.

## Decision

1. **A check without a verdict is repeated by a new checker**, at most three asks in total. This holds for the probe
   critic and for both reviewers. A stopped run, a refused account and a refusal are not asked again.
2. **The engineer never hears of it.** Only a finding goes back to a build.
3. **No answer is still no approval.** After the third ask the run fails and says that the change was not checked.
   It does not build again.
4. **The critic can work.** Its fork gets a copy of `node_modules` and the virtual environment. It is told its time
   limit, and that the test command has just passed, so that it spends its time on its own probes.

## Consequences

- A lost answer costs one more check instead of a build, a test run and all checks after it.
- In the worst case a dead model costs three critic calls (30 minutes, at most $4.50) before the run fails.
- What every ask cost is counted in the run, also when it gave no verdict.
- A copy of the packages costs disk space for as long as the critic runs. It is a copy and not a link, so a probe cannot
  change what the candidate is tested with.
