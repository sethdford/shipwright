# 0079. The second reader reports acceptance tests that reject a correct change

Status: accepted
Date: 2026-12-25

Changes point 1 of [ADR-0054](0054-acceptance-tests-get-a-second-reader.md).

## Context

[ADR-0054](0054-acceptance-tests-get-a-second-reader.md) has a second reader look for tests that no correct change can
pass, and tells it to leave strict tests alone. A test can also accept one correct change and reject another, because
it fixes something that the issue leaves open: the words of a message, the order of a list, a name. The engineer may
not edit it, so a free choice of the test writer becomes a requirement that nobody asked for.

In arXiv 2611.31839, two judges of different companies that saw only the issue and the tests found 100 of 112 such
tests, and wrongly flagged 4 of 94 good ones. Shipwright has one reader here, so these numbers are not its own.

## Decision

1. **The same reader, in the same call, also reports tests that are too strict.** A run does not get another agent call
   for it, unless the reader objects.
2. **It must name the other correct change** that the test rejects, on a line that starts with `ALSO CORRECT:`.
   `TESTS: STRICT` without such a line is no objection. "Hard to pass" or "I would write it differently" is no reason.
3. **An exact value that follows from the requirements, the plan or the project stays exact.** The reader is told so.
4. **The writer loosens only the named lines** and keeps every criterion. The new tests take every step again: patch
   judge, proven red, second reader, lock.
5. **The test writer is told the rule before it writes**, so that most of these tests need no second round.
6. Everything else in ADR-0054 stays: the reader never edits a test, the last attempt is not read, it never stops a
   run, and `SW_ACCEPTANCE_SECOND_LOOK=off` skips it. A locked test stays locked.

## Consequences

- Looser tests can let more wrong changes through. Proven red only shows that a test notices when the change is
  missing. The merge rule still measures how many wrong versions the tests catch, with the bar at 80%.
- An objection costs one more call of the writer and up to one more of the reader. It also uses up one of the three
  attempts, so a reader who sees strict tests everywhere can leave the last attempt unread.
- The engineer can read the locked tests and adapt to them. That makes a strict test cheaper here than
  where the tests are hidden, and the gain may be smaller.
- How often the real model objects, and how often it is right, is not measured yet.
