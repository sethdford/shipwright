# 0102. Practice on merged changes, switched off until it is measured

Status: accepted
Date: 2026-12-31
Extends: [ADR-0048](0048-lessons-from-repaired-failures.md), [ADR-0099](0099-transcripts-stay-private-and-a-verifier-earns-its-word.md)

## Context

A repository with a history holds tasks with known answers: its merged changes. An agent can do one again, and the
tests that came with it say whether the work is right. Studies report that experience from such practice helps
later tasks. They also report that many lessons are noise, and nothing here has measured it.

## Decision

1. **An exercise proves itself first.** A merged change counts when it came with tests, is small, and those tests fail
   without it and pass with it. Finding exercises is free.
2. **The agent sees no answer.** It works in a copy of the files from before the change, without history. It gets the
   text that the author wrote about the change. The tests are put in afterwards, over whatever is there.
3. **A lesson has to earn its place.** After a failure, the agent writes one sentence about the repository. It is kept
   only when a new try with it passes, and another new try without it still fails. A lesson that repeats a line of the
   change, is too long for a rule, or tries to instruct its reader is not tried at all.
4. **No run practises by itself.** It is a tool for a person (`tools/practice/run.ts`), it asks for a budget each time,
   and it starts nothing that could go over it. What it keeps is printed. A person makes a lesson of it in the usual
   way ([0010](0010-repository-lessons-and-governance-pack.md)).
5. **The same exercises compare what an agent is told.** Proven facts and rules, a file outline and kept lessons are
   each tried against the same session without them. The rules for that stand in `docs/benchmark/comparisons.md`.

## Consequences

- One exercise costs up to four calls, so practice is dear. It is switched on for runs only after its comparison.
- Three tries can still agree by chance. Practice on many changes will keep some lessons that do nothing.
- The author's text can say more than an issue would, so exercises are easier than new work.
- The model may have seen a public change in its training. Changes from after its training end are better.
- No exercise was played yet. The parts were tried with a scripted agent, and `find` with this repository's history.
