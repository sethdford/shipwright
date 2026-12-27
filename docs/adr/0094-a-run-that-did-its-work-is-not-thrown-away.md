# 0094. A run that did its work is not thrown away

Status: accepted
Date: 2026-12-27
Extends: [ADR-0011](0011-patch-handoff-trust-boundary.md), [ADR-0062](0062-a-queued-run-asks-for-its-retry.md), [ADR-0091](0091-a-fixed-fault-restarts-what-it-stopped.md)

## Context

The run retro filed two issues about Shipwright itself on 2026-12-27, and the pipeline took both. Both runs did
their work, and both ended as failures:

- #9396 was built, tested and approved by the critic for $1.31. Then the judge refused the whole patch, because
  one line of it was in `docs/adr/`. The repository's own guide asks for that line, and nobody had told the
  engineer that only a person writes there.
- #9397 was already fixed by a merged change. The engineer said so and named the commit and the tests. The
  issue then read "The issue appears invalid or has no usable body", and stayed open.

The two failures closed the breaker's gate for 30 minutes. The retry of #9396 fell into them, was refused, and
nothing asked for it again.

## Decision

1. **The engineer is told the protected paths** before the build, from the same list that the judge uses.
2. **A decision record alone does not keep a patch out.** When the only protected files in a patch are in
   `docs/adr/` and it also changes other files, it is made again without them, judged again from the start, and
   lands. The run names the files it left out. The records stay protected: nothing an agent writes there lands.
   Any other protected file still refuses the whole patch, because the rest might be half a change.
3. **"Already done" is an answer.** It gets no retry and a comment with the evidence. An issue that the retro
   filed closes as completed, which starts the run it stopped again (ADR-0091). Every other issue is left to a
   person.
4. **A refused retry is asked for again.** Every 15 minutes the watchdog runs the auto-retry run again that
   failed longest ago, from 30 minutes after it ended until 26 hours after it was made. Every check, limit and
   gate in it decides anew.

## Consequences

- A person has to write the decision record of a change that needs one.
- An engineer who is wrong about "already done" closes a retro issue too early. The stopped run then starts
  once more, and if the fault is still there, the retro files a new issue.
- An auto-retry run that fails for another reason than a gate is also run again, for a day at most.
