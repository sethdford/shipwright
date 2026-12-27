# 0086. Reviewers get a map of what the run recorded

Status: accepted
Date: 2026-12-26
Extends: [ADR-0015](0015-spec-first-acceptance-tests.md), [ADR-0066](0066-a-model-of-another-company-reviews-last.md)

## Context

The pipeline's reviewers saw the goal, the issue, the plan and the diff. They did not see what the run knew: which
test was locked for which requirement, what failed on the way, what the execution critic ran and doubted, and what
the builder said about its work.

A study of trajectory-informed review (arXiv:2611.31316) compared these. Reviewers with only the diff found 23.0% of
the faults, with the whole transcript 2.8 points more, and with a short map that links each claim to its evidence 7.3
points more. It did not measure false alarms. Two warnings go with it: reviewers are misled by what the author says
about a change (arXiv:2610.13668), and about 40% of plausible wrong patches are accepted (arXiv:2611.33639).

## Decision

1. **Code makes the map, not a model.** It lists each requirement with its locked tests, or `NO locked test`; the
   test command and its counts on this change; tests that also fail on the base; and for each build of the run what
   failed, what was refused, and what the execution critic checked and doubted.
2. **The builder's last message is in it as a claim**, marked as unchecked. The reviewers are told that it shows
   nothing and that a passing test shows only what it asserts.
3. **The map is data, not instructions**, like the rest of what a reviewer reads. It is short (40 lines and one
   message for each build, three builds) and goes through the redaction of secrets first.
4. **All reviewers get it**, also the second reviewer of another company.

## Consequences

- **Measured with Opus 5.6, it made no difference.** `bun run planted:review` reviews changes with and without a
  planted bug, with and without the map. Without it the reviewers already found 20 of 20 bugs, with it 19 of 19 (one
  case did not run, at the $10 limit), and neither side refused a right change. These cases are too easy to show a gain.
- **With a small model (Haiku 5.5) it made no difference either.** In 240 reviews it found 59 of 60 bugs without the
  map and 58 of 60 with it, and refused 3 and 5 of 60 right changes. Both gaps are within chance.
- A review with the map cost 14% more on small changes ($0.170 against $0.150) and 2% more on large ones.
- It stays because the study found a gain on harder changes, it costs little, and no harm was measured. Whether it
  finds more in real changes is not known. Take it out if the merge record shows no gain.
- The planted map says that all went well, because nobody noticed the bug. A real one also holds what failed on the
  way, which these cases do not test.
