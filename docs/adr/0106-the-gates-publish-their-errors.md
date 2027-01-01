# 0106. The gates publish their errors, and the benchmark asks whether a change is ready

Status: accepted
Date: 2027-01-01
Extends: [ADR-0093](0093-a-public-benchmark-with-its-rules-written-first.md), [ADR-0105](0105-a-change-says-who-asked-for-it.md)

## Context

A gate that stops good changes costs more than it saves, and one that misses faults gives false comfort. Our gates were
tested with cases that we wrote ourselves, and they passed all of them. Nobody had tried them on changes that we did not write.

The benchmark had a gap of the same kind. It counts a change as solved when the hidden tests pass, and they see neither a
forgotten debugger nor a fix without a test.

## Decision

1. **Every gate that asks no model is tried on 400 changes that their projects merged.** What it stops is counted. Then
   one fault at a time is written into the changes that passed, and what gets through is counted. Both stand in
   [gate-errors.md](../reference/gate-errors.md), good or bad, with the command that counts again.
2. **Rules are learned on other changes than the published ones.** July's tasks of the benchmark and a first 400 changes
   were used to find faults in the gates. The published 400 chose none. Once a fault that they show is repaired, other rows take their place.
3. **Faults that no gate knows belong in the set**, such as an order to the agent without any of the usual phrases.
4. **The benchmark shows "ready to merge" as a second number.** A solved try is ready when the audit finds nothing in it
   and a test came with the fix. The same code asks it of every contestant. The reference fixes with their tests pass it in 109 of July's 111 tasks.
5. **Ready in every try counts more than ready once.** The report shows for how many tasks that is so.
6. **The second number decides no claim.** Who wins was written down before, and stays as it is.

## Consequences

The first look found faults in our own gates, which are repaired:

- The gate against hard-coded examples would have refused 3 of July's 111 merged fixes, without a way around it. It read the
  tests too, where examples belong, and took names of states for examples.
- `model.fit(x)` in a Python test counted as a focused test.
- Skipped tests, debug prints and questions for the test runner were not known in Rust and Go, nor `@unittest.skip` in
  Python.

What is still open is on the page: most changes that take assertions out and add others get past the audit. "Ready" asks only what a program can see. Whether a
person would want the code takes a reviewer, and costs money.
