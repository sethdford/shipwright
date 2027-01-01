# 0104. A test that fails only in the crowd is asked again by itself

Status: accepted
Date: 2026-12-31
Extends: [ADR-0095](0095-one-question-one-test-run.md)

## Context

The test stage forgives only a failure that the base has too. In the third pilot of the public benchmark
([ADR-0093](0093-a-public-benchmark-with-its-rules-written-first.md)) a right change of a Java project met a test of a
thread pool that it could not have touched. It failed once, the base passed it, and the change went back to the build.
There was nothing to repair, and the next run of the suite takes about 25 minutes. The time ran out.

## Decision

1. **A new failure is asked again by itself**, with the command for one file that the adversarial tests use (0095).
   It must pass twice, and the output must say that a test ran and passed: a command that ran nothing succeeds too.
2. **Only where chance is likely.** The change did not touch the test's file, the file is certain, and the failures lie
   in three files at most. In every other case, and when any of them fails once more, the failure counts as before.
3. **It is not a clean pass.** The test is kept with the failures of the base, marked as "passes by itself". The
   reviewer and the pull request see it, and such a change does not merge without a person.

## Consequences

- A change that breaks a test only together with others gets as far as the review. The name of the test, the
  project's own checks and a person stand between it and the main branch.
- Go, Rust, Gradle and monorepos run by Turborepo print names that do not lead to one file for certain. Nothing
  changes for them.
