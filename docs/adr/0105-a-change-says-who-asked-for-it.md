# 0105. A change says who asked for each part

Status: accepted
Date: 2027-01-01
Extends: [ADR-0085](0085-gaps-that-the-review-names-are-closed-beside-the-locked-tests.md), [ADR-0086](0086-reviewers-get-a-map-of-what-the-run-recorded.md)

## Context

Our reviewers go from each requirement to the code. So they find what is missing, and can miss what is there and nobody
wanted. A test can't find it either, because a test checks what somebody thought of. Benchmarks that judge whether a
change can be merged, and not only whether its tests pass, report far lower scores for the same agents.

We read the code of other factories for an answer. hivemill (MIT) has its judge name who asked for each behaviour
change, and refuses what nobody asked for. Our own pilots showed the danger of one more check: Shipwright often had a
working fix and lost it to its own checks.

## Decision

1. **The reviewer writes a map.** Each behaviour that the diff changes gets one line: the exact words that ask for it,
   why the asked part needs it, or that nobody asked. When in doubt it counts as needed.
2. **Code checks the map, not a second model.** A quote has to be in the request. Every changed code file has to be in
   the map. Only the goal, the issue and a person's messages are the request. The plan is not: an agent wrote it.
3. **Nobody asked: it goes back once.** The engineer takes the part out. If it is still there after that, the run goes
   on, and the pull request waits for a person, who sees it listed. A working fix is never lost over this.
4. **A weak map stops nothing.** A wrong quote, a file without a line or no map at all is listed in the pull request.
   It costs no new build.
5. **The audit of the diff is tested with planted problems.** `planted-diffs.ts` holds small diffs with one fault each,
   and a clean twin for most of them. Many are ported from karkhana (public domain). A new rule brings both.
6. **Retries after a passing fault are spread out.** Each waits up to half as long again. The extra part follows from
   the issue and the attempt, so a replay gives the same time.

## Consequences

- Planted problems showed that the audit missed deleted `assert.equal`, Go and bare Python assertions, conflict markers,
  files of a merge tool and breakpoints. It finds them now, and stops none of the clean twins.
- Two factory scenarios, `unasked-part` and `unasked-part-stays`, play both endings with a scripted model.
- Not measured yet: how often a real reviewer calls a needed part unasked, or misses one. That costs money. Until then
  the one repair and the person at the end limit what a wrong call can cost.
- A review gets a little longer, and a change with an unasked part costs one more build.
