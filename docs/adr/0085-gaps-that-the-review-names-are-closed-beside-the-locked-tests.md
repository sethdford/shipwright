# 0085. Gaps that the review names are closed beside the locked tests

Status: accepted
Date: 2026-12-25
Extends: [ADR-0078](0078-test-gaps-are-closed-before-the-review.md)

## Context

A reviewer who doubts a locked acceptance test tags the finding `[Locked]`, and the pull request waits for a
person. The builder may not edit the test, so a rebuild can change nothing. That is right for a test that is
wrong. It was also used for a test that is right but leaves something unchecked: #9366, the last piece of a split
issue, waited because its test stopped comparing after the token lines, "a coverage gap rather than a wrong test".

Two ways back to a test writer existed. ADR-0054 and ADR-0083 send acceptance tests back before the lock, and
prove the new ones red. After the build they can't be red any more, and replaced tests hold the merge by
themselves (ADR-0058). ADR-0078 adds tests to a finished change, which is what a gap needs.

## Decision

1. **The reviewer tells the two apart.** A locked test that is wrong stays `[Locked]`, and a person decides. A gap
   gets the tag `[Gap]`, with the input and the result that no test checks.
2. **A `[Gap]` gives a test writer one round in a run.** It takes the round of ADR-0078: a clone of its own, half of
   what is left of the budget and at most $2, only added lines in tests, never in a locked one, within the size
   that merges by itself. In a fresh copy all tests must pass.
3. **What it added is tested and reviewed like the rest.** The `test` stage and every reviewer run again. The
   reviewer, not the test writer, says whether the gap is closed.
4. **The merge rule is unchanged.** A gap that is still named holds the merge, as before. So does one that got no
   round, because it was not useful, the money was short, or a person has to merge anyway.
5. `test.close_gaps: false` switches off this round and the one of ADR-0078.

## Consequences

- A gap costs up to $2 for the round and a second review. A change without a gap costs nothing more.
- Only the second review checks that the new test catches the wrong version. The writer is told to try that, but
  nothing measures it, unlike the wrong versions of ADR-0078.
- Reviewers are now asked about gaps, so they may name more of them. A second review that names a new gap holds
  the merge, because there is one round. How often the real model does this is not measured yet.
- `bun run factory review-gap` plays the whole story with a scripted model.
