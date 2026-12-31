# 0078. Test gaps are closed before the review

Status: accepted
Date: 2026-12-25
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md)

## Context

The merge rule wants the tests to catch 80% of small wrong versions of a change. The score was measured only in
the `merge` stage, when nobody could add a test any more. A correct change with weak tests (the replay of #9225:
66%) then waited for a person, who read in a comment which wrong versions the tests miss.

Weak tests are normal for agents. In TestSuiteBench (arXiv 2610.13065) Opus 5 wrote 96% valid tests that caught
55.5% of the wrong versions. SWE-ABS (arXiv 2603.00520) writes tests against the wrong versions that got through.

## Decision

1. **The `test` stage looks for gaps after the tests pass**, with the same wrong versions as the merge rule. It does
   so only when the change could still merge by itself: a template that merges, no high-risk file, and a size
   within the rule. It stops after ten minutes and goes on with what it found.
2. **Below 80%, an agent gets one round in a run** to add tests, in a clone of its own. It may spend half of what is
   left of the run's budget and at most $2.
3. **Only added test lines land.** The patch goes through the judge (ADR-0011), and is refused when it touches
   anything that is not a test, deletes a line, touches a locked test, or makes the change too large for the rule.
   Since 2026-12-31 the agent hears how many lines and files are left, and no round starts when no test would
   fit: for #9408 and #9412 it wrote good tests that were thrown away for their size.
4. **The new tests must be worth it**: in a fresh copy they pass on the change and catch at least one wrong version
   that nothing caught. Then the whole `test` stage runs again.
5. **The round never fails a run.** Without a useful answer the change goes on as it was, and may wait for a person.
6. **The merge rule is unchanged.** It measures the score again on the commit that would merge, against the same 80%.
7. `test.close_gaps: false` in a template switches the round off.

## Consequences

- The review comes after the round, so it reads the new tests too.
- The agent knows the wrong versions that the merge rule tries later. The score then says that the tests were made
  to catch them, and no longer that they happened to. The prompt forbids tests that read the source text, but no
  check enforces it. A second set of wrong versions, kept from the agent, would measure this independently.
- A wrong version that behaves like the code can't be caught. The agent may say so, and that excuses nothing.
  Only one that is the same program without its types and comments is left out from the start (ADR-0047).
- A run takes longer: up to 21 more runs of the suite before the round, and about as many to check it.
- `bun run factory test-gap` plays the whole story with a scripted model. On main before this change the same run
  waits for a person with a score of 0%.
