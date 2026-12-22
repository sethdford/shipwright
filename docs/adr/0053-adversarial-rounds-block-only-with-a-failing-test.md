# 0053. An adversarial round blocks only with a failing test

Status: accepted
Date: 2026-12-22

## Context

Every shipped template promised an adversarial review with up to five cycles. The bash pipeline had one. The
TypeScript pipeline read its report, and nothing wrote it. The bash version blocked on the reviewer's own
words, and a model that is told to find problems always finds some.

## Decision

1. **`compound_quality.adversarial: true` starts a round** after the other checks of that stage pass. An agent
   that can only read looks for what the change gets wrong, and answers with at most three new test files.
2. **Shipwright runs the tests** in a throwaway copy of the change. A test counts only when it fails twice and
   the suite does not fail in the same way without it. A test that passes is dropped.
3. **A second agent call decides whether a failing test is fair**: do the requirements, or the behaviour
   before the change, call for what it expects? When it is not sure, the test does not count.
4. **What is left sends the change back to `build`**, with the test and what it shows. After the repair the
   same tests run again, without an agent, before a new round starts.
5. **`max_cycles` limits the rounds of a run.** The run's self-healing limit still applies as well.
6. **A round never stops a run by itself.** No usable answer, or too little budget left, is said and passed.
   A round may spend half of what is left of the run's budget, and at most $2.
7. The tests never reach the checkout. The build agent adds them, and its patch is judged as always
   ([ADR-0011](0011-patch-handoff-trust-boundary.md)).

## Consequences

- A change without a bug costs one more agent call, and one more run of the suite when tests were tried.
- Each fair or unfair failing test costs up to three more suite runs and one more call of at most $0.50.
- A test command that names its files does not run an added test, so a round finds nothing there.
- When a repair fails until the self-healing limit, the run fails and names the test.
