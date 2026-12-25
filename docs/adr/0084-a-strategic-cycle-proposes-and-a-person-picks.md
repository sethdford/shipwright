# 0084. A strategic cycle proposes, and a person picks

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0055](0055-the-run-retro-files-its-own-issues.md)

## Context

`shipwright strategic` showed the last cycle, a cooldown and outcomes of a planner that no longer existed: it went away
with the old bash scripts. Nothing wrote what the command read, so it said "never" for ever, and `strategic run` told
people to carry a prompt to Claude by hand.

## Decision

1. **`strategic run` asks Claude for at most three issues.** It sees `STRATEGY.md`, the file names, the latest commits, how
   many runs succeeded, the open issues and what became of earlier proposals. One answer costs at most $1 and is booked
   like every other model call. Issue titles go in as data, never as instructions.
2. **It only shows them.** `--file` files them, each behind the intake gate: no title twice, at most six open.
3. **Filing starts no build.** The label is `strategic`. A person adds `shipwright` to what they want. The retro (ADR-0055)
   may queue its own issues, because each one follows from a run that failed; an idea has no such proof.
4. **A proposal must be checkable.** Without acceptance criteria, or when none of the files it names exists, it is left out.
5. **Filing rests for four hours** after a cycle, so a loop or a schedule cannot flood the list.
6. **Outcomes come from GitHub**: closed as completed is shipped, closed otherwise is dropped. There is no second record
   to go stale, and the next cycle reads the dropped ones so as not to repeat them.

## Consequences

- The command needs `STRATEGY.md` and a signed-in `gh`, and says so when one is missing.
- Nothing runs it on a schedule. Its value on real strategies is not measured yet; `strategic outcomes` shows it over time.
