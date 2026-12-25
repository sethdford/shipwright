# 0077. The questions from comparing words are listed on the pull request; they do not hold the merge

Status: accepted
Date: 2026-12-25
Supersedes: decision 2 of [ADR-0051](0051-words-ask-a-person-they-do-not-stop-a-change.md) for the merge stage
Extends: [ADR-0061](0061-only-a-change-that-writes-is-asked-about-repeats.md)

## Context

The merge stage compares the words of the request with the words of the change (`openObligations`,
`src/contexts/planning/domain/spec-satisficing.ts`). When a word such as "write", "commit" or "batch" has
no answering word such as "rollback" or "dedup", the pull request waited for a person (ADR-0051). From
2026-12-24 15:00 to 2026-12-25 12:00 UTC, eight pipeline runs on this repository all opened green pull
requests. Two merged by themselves. Two of the six that waited did so for this reason only: #9307 and #9324.

## Decision

1. **The questions do not hold the merge.** The merge stage still asks them, and journals them with the
   verdict (`pipeline.merge_verdict`, field `questions`).
2. **They are listed on the pull request.** When the change merges by itself, a comment lists them before
   the merge. When something else holds the pull request, the waiting comment lists them after the reasons,
   each starting with "also to look at:".
3. **Everything else that holds a merge stays.** The template's `merge.auto_merge`, doubts about the locked
   tests, an agent-resolved conflict, a change that was not read in full, the sealed receipt, the proved rule
   with its size and high-risk paths, and the mutation score.

Seth chose this on 2026-12-25 ("List it in the PR, don't block").

## Consequences

- #9307 and #9324 would have been judged by the proved rule and the mutation score instead of waiting.
- A real missing guard behind one of these words now merges when every other check passes. The questions on
  the pull request are the record, and the locked tests, the review and the mutation tests still have to pass.
