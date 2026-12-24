# 0058. The engineer can object to a locked acceptance test

Status: accepted
Date: 2026-12-23

## Context

[ADR-0054](0054-acceptance-tests-get-a-second-reader.md) lets a second reader look for tests that no correct change can
pass, before they are locked. It left open what happens when the reader misses one, because replacing a test after a
failed build "would give a failing build a way around its tests".

It happens. On `sharkdp/fd` (Actions run 51387391464) the first tests passed their second reader and were locked. The
engineer reported that two of the five could not pass without breaking the project's own tests. It said so in three
iterations, nobody read it, and the circuit breaker ended the run after $1.20.

## Decision

1. **The engineer may object, and only that.** It ends its answer with `LOCKED_TEST_WRONG: <reason>`. The loop then stops
   at once, if a test really fails; it runs the locked tests itself to know (ADR-0015). The locked files stay out of the
   engineer's reach as before.
2. **An independent reader decides.** It sees the requirements, the tests and the claim, marked as a claim, and checks the
   project itself. Only the exact last line `TESTS: WRONG` counts. No answer or an unclear one means the lock stands.
3. **When the reader agrees, the test writer writes the tests again,** with the reader's reasons. The new tests pass the
   same steps as the first ones: patch judge, proven red on code without the change, second reader, lock. The old ones
   leave the branch in a commit of their own.
4. **One more build follows**, on the new tests or with the reader's reasons why the old ones are right. A second
   objection fails the build.
5. **Tests are replaced at most once for an issue's branch**, and only before any of the change is on it, since new tests
   could not be proven red after that.
6. **A person merges.** The merge stage never merges a change whose tests were replaced by itself, whatever its other
   evidence says. The reason is on the pull request.

## Consequences

- A wrong test costs one reader, one writer and one more build, not the run.
- An engineer who only wants easier tests has to convince a reader who can look, then pass new tests that somebody else
  wrote, and still ends up in front of a person.
- The reason for the replacement is kept beside the lock (`replaced.md`), so a resumed run knows it too.
- `bun run factory wrong-test` plays the whole story with a scripted model.
