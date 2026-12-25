# 0054. Acceptance tests get a second reader before they are locked

Status: accepted, point 1 changed by [ADR-0079](0079-the-second-reader-reports-tests-that-are-too-strict.md)
Date: 2026-12-23

## Context

Acceptance tests are written before the change, proven red and locked
([ADR-0015](0015-spec-first-acceptance-tests.md)). Red says that a test fails now. It does not say that a correct
change can ever make it pass. With a real model, 3 of 14 runs of the lessons comparison (Actions run 51211776313)
ended on such a test. One expected the order id `1` where the shop has `"1"`, one looked for a product name in a
number, one had test data that could not lead to its result. The build agent named the mistake each time. It may
not touch a locked test, so it spent three iterations and the run failed.

## Decision

1. **After the tests are proven red and before they are locked, a second agent call reads them.** It gets the
   requirements, the tests and the output of the red run, and can look at the project in a throwaway clone. It
   looks only for tests that no correct change can pass, not for strict ones or ones it would write differently.
2. **When it finds one, the tests go back to their writer** with the reasons, as any other refused attempt.
3. **It can only refuse.** It never edits a test, and the tests it lets through are the ones that were proven red.
4. **It never stops a run.** Only the exact last line `TESTS: WRONG` refuses. A failed call or an unclear answer
   counts as no objection, and the last attempt is not read, because nobody could repair it.
5. `SW_ACCEPTANCE_SECOND_LOOK=off` skips it, so that its effect can be measured.

A locked test stays locked. Whether a wrong one may be replaced after a failed build is a different question: it
would give a failing build a way around its tests.

## Consequences

- Every run with acceptance tests costs one more agent call, two at most. It counts in the cost of the build stage.
- `verify-red` prints the output of the tests also when all is well.
- A wrong test that the reader misses, or one in the last attempt, still ends the run as before.
