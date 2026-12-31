# 0099. Transcripts stay private, and a verifier earns its word on hidden repositories

Status: accepted
Date: 2026-12-31
Extends: [ADR-0012](0012-learned-merge-verifier.md), [ADR-0098](0098-a-thin-build-with-every-check-outside-it.md)

## Context

In the first pilot three of the four runs that Shipwright called finished were graded wrong. Nothing it checks says
how likely a change is to be right. The verifier of 0012 learned from merged pull requests, which are few and say
little, and its trainer went with the unused commands (0090). What an agent did on the way was thrown away, though
it is known to tell good work from bad: whether it ran the tests, how they ended, what it changed afterwards.

A transcript can hold whatever a command printed. This repository, its workflow artifacts and its state branch are
public.

## Decision

1. **Transcripts are off until somebody asks** with `SHIPWRIGHT_TRANSCRIPTS` (`on`, or the full path of a folder).
   They go to a folder and files that only this user can read. Nothing in Shipwright uploads them.
2. **Secrets are taken out before the file is written**: the exact value of every secret in the environment, and what
   looks like a key. A line that was cut off is left out. This makes a leak less likely; it does not make a
   transcript fit to publish.
3. **What may be published is numbers.** Turns, calls, failed calls, edits, runs of tests, how the last one ended, and
   edits after it. `steps.ts` writes them, and only that file leaves the machine with the benchmark's results.
4. **The verifier learns from changes that hidden tests graded** (`tools/verifier/`): their size, the project's own
   tests, the steps, what an adversarial round found (0053), and a reviewer's scores. The reviewer never sees the
   hidden tests.
5. **The reviewer holds one claim against its evidence.** A first question splits the change: up to five sentences,
   copied from the issue, each with the parts that do it and the parts that test it. A sentence that the issue does not
   hold is dropped. Each claim is then a question of its own, asked more than once, and "cannot tell" is an answer. The
   lowest claim counts, not only the average. One more question asks whether everything else still works.
6. **What ran weighs more than what was said.** The fit pulls the weight of a reviewer's scores to zero four times as
   hard as that of tests, steps and adversarial findings. An objection without a test needs many examples to count.
7. **Every round starts with known changes**: three right ones, from the tasks' own solutions, and three wrong ones that
   a run vouched for and the hidden tests failed. The reviewer must score the right one higher in 8 of the 9 pairs, or
   the round is void and nothing more is asked. One blind reviewer in ten gets through by chance. After two void rounds
   that model is not asked again. Known changes never teach the verifier.
8. **It is judged on hidden repositories.** Each repository is scored by a model that never saw a change of it, the
   report names each repository, the worst first, and the rules were written before the first paid run:
   - Not clearly better than size and tests alone, with 95% certainty: **stop** the work on it.
   - Better, but it would have merged a wrong change, or fewer than 60 changes: it stays in the **shadow**.
   - 60 or more it would have merged, from 10 repositories or more, none wrong: it is **ready for the final word**.
   - The same again on a set that was used for nothing else: it **may decide**. Such a set is sealed after one look. Then
     at most about 1 in 20 is wrong, with 95% certainty, if the changes are independent; those of one repository are not
     quite, which is why repositories are counted too.
9. **No run asks it yet.** It gets a place in a run only when these rules say so.

## Consequences

- Rehearsed with made-up changes: a reviewer that is always right may decide, noise is stopped, and one that is often
  right stays in the shadow. That tests the rules, not the verifier.
- Points 5 to 8 come from reader studies in `ai-research`. Those were small and judged mathematics, not code, so they are
  reasons to ask this way and no proof that it works.
- The pilot of July gives ten right and three wrong known changes. With only three wrong ones every round uses the same.
- Known changes, tasks and transcripts are other people's code. They stay out of this repository.
- 60 changes without a mistake is a small sample. It allows a trial, with every merge still watched for reverts.
- Transcripts of the benchmark's own runs are deleted with the machine; only their steps are kept.
