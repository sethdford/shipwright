# 0107. A correction in a review becomes a rule that names the fix

Status: accepted
Date: 2027-01-01
Extends: [ADR-0101](0101-a-rule-comes-with-its-evidence.md), [ADR-0010](0010-repository-lessons-and-governance-pack.md)

## Context

A person who writes "use the logger" in a review says it once, and the next agent makes the same mistake. Lessons
(ADR-0010) come from failed runs, and a corrected change did not fail. They are also text in a prompt, which an agent can
overlook. A check does not overlook anything, and when its message names the fix, the agent needs no second guess.

## Decision

1. **Only a suggested change counts.** There the person wrote the old line and the better one. Free text would need a
   model to guess what it forbids.
2. **One name for one other name.** `shipwright governance rules --from-reviews` looks for suggestions that replace
   exactly one name, such as `console.log` by `logger.info`. Anything more is a rewrite, and nothing is proposed.
3. **The repository has to agree.** No file of that kind in the same top folder may use the old name, and at least two
   have to use the better one. That keeps out new names for single variables. What fails is shown with the reason.
4. **Only people who may push are heard.** Anybody can comment on a public repository, and bots comment a lot.
5. **The rest is ADR-0101.** `--write` saves the rule with links to the comments, a person merges it, and a change that
   breaks it goes back to the builder once, with the better name in the message. When the file that shows the better name no longer uses it, the
   rule is held back.

## Consequences

- It finds few rules, and only about names. "Handle the empty case too" stays with the lessons and the reviewers.
- It reads the latest 100 comments on lines of pull requests, when a person asks. Nothing runs by itself.
- That a corrected mistake does not come back is shown by a test from the comment to the refused change. How often that
  happens in real work is not measured: this repository has no such suggestion yet.
