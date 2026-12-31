# 0095. One question, one test run

Status: accepted
Date: 2026-12-28
Extends: [ADR-0053](0053-adversarial-rounds-block-only-with-a-failing-test.md), [ADR-0092](0092-what-a-small-issue-does-not-wait-for.md)

## Context

In the pilot of the public benchmark ([ADR-0093](0093-a-public-benchmark-with-its-rules-written-first.md))
plain Claude Code took 1 to 16 minutes for a task and about $1.10. Shipwright took 8 to 98 minutes and about $6.
Two Java tasks ran out of time at 98 minutes. The logs show where the time went:

- **The whole suite ran six to eight times for one task.** In one Java project a run takes about nine minutes. Three
  of the runs were for one test of the adversarial round: with the test, without it, and with it once more. They
  took 28 minutes, and the test passed.
- **Each repair tested the base again**, though the base is the same commit all the time.
- **A design was written for a team without an architect.** ADR-0092 dropped it only for small issues, and only in
  templates where nobody approves it. A run without a person approved it by itself.
- **The logs did not say what a stage cost.** The build was $1 to $4 of $4 to $10. The rest had no address.

## Decision

1. **A test of an adversarial round runs by itself**, with the command for one file that the acceptance tests use
   ([ADR-0015](0015-spec-first-acceptance-tests.md)). The file is new, so nothing but the change can make it fail.
   It counts when it fails twice for a reason that a test fails for. When the command finds no test, or the
   project's test command does not say how to run one file, the whole suite answers, as before. The command is an
   argument list and never passes through a shell.
2. **A run tests its base once.** The output is kept with the run, the commit and the command.
3. **A team without an architect makes no design**, in every size, when no person is asked to approve it.
4. **Every stage prints its time and what it cost.**
5. **The access keys of Amazon's documentation are no secret.** They end in `EXAMPLE`. One of them in a test cost
   the build a second round of about 20 minutes.

The test stage still runs the whole suite on the judged patch. The build loop ran it before, but beside code that
an agent wrote (ADR-0011).

## Consequences

- By the pilot's log, the Java task above would have ended about 28 minutes earlier, inside its limit.
- An adversarial test that only fails together with others is no longer found. It was a bug of that test more
  often than of the change.
- A medium issue is built from its plan alone. Whether that costs quality is not measured. The pilot's result
  gives no sign that the design helped.
- What a run costs is still too much. The next pilot shows by stage where the rest goes.
