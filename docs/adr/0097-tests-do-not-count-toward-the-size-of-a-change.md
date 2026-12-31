# 0097. Tests do not count toward the size of a change

Status: accepted
Date: 2026-12-31
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0064](0064-a-big-issue-becomes-small-ones.md), [ADR-0085](0085-gaps-that-the-review-names-are-closed-beside-the-locked-tests.md)

## Context

A change may merge without a person when it has at most 150 lines in 6 files. Every line counted, so the rule
worked against the tests that it also asks for. About two thirds of the lines in the pipeline's changes are
tests. In the first set of fresh issues #9408 and #9412 waited for a person only because of their size, after a
round had added good tests to them (ADR-0085). Generated reference pages counted too, although nobody reads
them in a review and a check compares them with what they are made from.

## Decision

1. **Lines added to a test file do not count, and the file does not either.** A test file is known by its own
   name, in a convention of `test-path.ts`. A fixture or helper in a test folder counts in full, and so does a
   name that only looks like a test. A file of code that is renamed to a test counts.
2. **Lines removed from a test still count.** A change that takes tests away stays as limited as before.
3. **Generated docs do not count.** They are `.md`, `.mdx` or `.txt` files that `.gitattributes` marks
   `linguist-generated`, read from the base branch, so a change cannot mark its own files. The mark does nothing
   for code. `.gitattributes` itself is now a high-risk path. The merge rule asks for no mutation score of them
   either (added after #9455 waited only for the generated `llms-full.txt`).
4. **The proved rule and its limits stay as they are.** Only what is counted for `linesChanged` and
   `filesChanged` changed. Every file is still compared with the high-risk paths.
5. **The review still has to see everything.** A diff over 32,000 characters waits for a person as before. So
   acceptance tests over 200 lines go back to their writer once (it was 75), and a round that adds tests may add
   150 lines.

## Consequences

- A person sees fewer pull requests that are small in code and thorough in tests.
- Code can hide in a file that is named like a test. Such code runs only when something that counts imports it,
  and the review and the diff audit read the test files too.
- A size that a run recorded before this change was counted the old way.
- With git older than 2.40 generated docs still count.
