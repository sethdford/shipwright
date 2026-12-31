# 0047. The pipeline merges only what the proved rule allows

Status: accepted
Date: 2026-12-22
Extends: [ADR-0017](0017-pr-steward.md), [ADR-0021](0021-signed-proof-attestations-and-trust-gate.md), [ADR-0046](0046-proofs-about-the-shipped-code.md)

## Context

`autoMergeAllowed` has a Lean proof (0046), but only the `trust` command asked it. The pipeline's `merge`
stage merged any PR whose checks were green and whose review comments were handled, whatever its size and
whatever files it touched. The pipeline also never measured a mutation score, which the rule requires for
code. Asking the rule without measuring one would have stopped every code change.

## Decision

1. **The `merge` stage asks the proved rule** after it has seen the PR green. It gives the rule only
   evidence about the commit that would be merged: the receipt must name that commit and carry a trusted
   seal (0044), and the size comes from git. Unknown size, a diff too long to have been checked in full, a
   missing or stale receipt, or an untrusted seal means no.
2. **The stage measures the mutation score itself**, and only when nothing else says no. In a disposable
   clone it makes up to 20 small wrong versions of the changed lines and runs the tests on each. A score in
   the receipt file is ignored. The tests are the project's own, the locked acceptance tests, and the other
   tests that the change adds, which a project's test command may leave out (#9399). A wrong version that is
   the same program, because only a type or a comment differs, is not tried. No score counts when the tests fail in the clone, time runs out (30 minutes),
   a changed source file is in a language without mutation support, or nothing could be mutated.
3. **Exactly the checked commit is merged.** The merge passes `--match-head-commit`.
4. **A no is not a failure.** The PR stays open with a comment that says why, and the run waits. A person
   merges the PR, or runs `shipwright pipeline approve merge` and then `shipwright pipeline resume`.
   A running daemon does the second step for the runs it started, also after a person merged the PR.
   `--skip-gates` does not answer for a person. An approved PR still has to be green.

## Consequences

- These now wait for a person: more than 150 lines or 6 files (since [ADR-0097](0097-tests-do-not-count-toward-the-size-of-a-change.md)
  without added test lines and generated docs), high-risk paths, changes to shell or other
  files without mutation support, projects whose tests don't run in a fresh clone, and PRs that the steward
  had to fix, because their receipt is about an earlier commit. (Since [ADR-0087](0087-a-pull-request-that-the-steward-changed-is-checked-again.md)
  such a PR is checked again and gets a new receipt.)
- A small code change takes longer to merge: up to 21 more runs of the test command.
- An approval covers the PR as it is when the run resumes, not the commit named in the comment.
- The clone shares the installed `node_modules`. Tests already run with those packages in the checkout.
- The rule is proved. The code that collects its evidence is tested, not proved.
- A change can pass the test stage while tests that already failed on the base branch still fail. For the merge
  rule that is not a green test run: the receipt names those tests, and the PR waits for a person.
