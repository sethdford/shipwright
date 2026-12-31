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
   tests, the steps, and a reviewer's scores. The reviewer scores four statements separately, several times, and never
   sees the hidden tests. It may say that the diff cannot tell. How far its scores are apart counts too.
5. **It is judged on hidden repositories.** Each repository is scored by a model that never saw a change of it, and
   the rules were written before the first paid run:
   - Not clearly better than size and tests alone, with 95% certainty: **stop** the work on it.
   - Better, but it would have merged a wrong change, or fewer than 60 changes: it stays in the **shadow**.
   - 60 or more it would have merged, from 10 repositories or more, none wrong: it **may decide**. Then at most about 1 in 20 is wrong, with 95%
     certainty.
6. **No run asks it yet.** It gets a place in a run only when these rules say so.

## Consequences

- Rehearsed with made-up changes: a reviewer that is always right may decide, noise is stopped, and one that is often
  right stays in the shadow. That tests the rules, not the verifier.
- 60 changes without a mistake is a small sample. It allows a trial, with every merge still watched for reverts.
- Transcripts of the benchmark's own runs are deleted with the machine; only their steps are kept.
