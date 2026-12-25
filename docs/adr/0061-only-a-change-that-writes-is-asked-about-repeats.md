# 0061. Only a change that writes is asked what a repeated request does

Status: accepted
Date: 2026-12-24
Extends: [ADR-0051](0051-words-ask-a-person-they-do-not-stop-a-change.md)

## Context

The merge stage waits for a person when the request has a word such as "create", "retry" or "post" and the
change shows no guard against doing the work twice (ADR-0051). A replay of #9205 ended in a correct pull
request that waited for this reason only. The change counts the errors in a log. The issue names the file
`post-tool-use.sh`, and that was the word.

## Decision

1. **The question about repeated requests needs a change that may do something.** `mayHaveEffects`
   (`src/contexts/planning/domain/change-effects.ts`) looks in the diff for names, commands and queries that
   write, send, start or keep something. Without any, the merge stage leaves that one question out.
2. **In doubt it asks.** Whole hunks are read, so a new condition around an old write counts, and so does a
   guard that was taken away. A diff that can't be read, or a file without a readable hunk, counts as a write.
   Tests, Markdown, imports and comments do not count.
3. **Shipwright's own marks are not part of the request.** The issues it files end with a hidden mark such as
   `split:create:<id>`. The word "create" in it made piece 2 of #356 wait, a change that only counts. The
   exact marks are left out; other hidden comments still count (added 2026-12-25).
4. **Everything else stays.** The words in the request still have to be there. The questions about a failure
   halfway and about two callers at once do not look at this, and neither does any other merge rule.

## Consequences

- #9205 would no longer wait for this reason.
- It is a list of words. A write behind a name that says nothing, more than three lines away from the
  changed lines, is not seen. The other merge rules still judge such a change: sealed evidence, review,
  passing tests, the mutation score, size and high-risk files.
- Of the last 150 commits on main, about one in five has nothing of the kind, and most of those touch only
  tests or documents. So the question is rarely left out.
