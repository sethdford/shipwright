# 0072. One implementation for a shared job

Status: accepted
Date: 2026-12-25

## Context

The contexts were written one after another, and each brought its own copy of the same small jobs: about 35 functions
that add to a usage counter, 37 that read an option, 20 calls of Z3, 14 ideas of what a test file is, 8 FNV hashes, 4
one-time signature schemes with 3 SHA-256s, and 4 ways to find and build a Rust program. The copies had drifted apart,
and some of the differences were faults:

- Five commands added an event by rewriting the whole event log. An event that a run wrote at the same moment was lost.
- Some readers took Z3's `unsat` as a proof although Z3 had reported an error first, and so had left out a part of the
  problem.
- Three of the four ways to find a Rust program used one that was older than its source.
- The guards that protect tests knew fewer languages than the rest of Shipwright.

## Decision

A job that more than one context needs has one implementation, in the innermost place that can hold it:

- `src/shared/kernel` when it is pure or works through a port (`WorkspaceStore`, `WorkQueue`): `counters.ts`,
  `event-log.ts`, `flags.ts`, `json.ts`, `native-binary.ts`, `numbers.ts`, `sha256.ts`, `solver.ts`, `test-path.ts`,
  `text.ts`, `work-lease.ts`, `wots.ts`.
- `src/adapters` when it touches the machine: `files.ts`, `process/child-env.ts`.
- The context that owns the job when only one does.

`tools/arch/one-implementation.test.ts` fails when two files hold the same function of four lines or more, also when
the copy has other names. The dashboard may not import `src/` (F3), so it is checked by itself.

Rows are added to a shared log with `WorkspaceStore.appendText`, never by writing the file again.

## Consequences

- A fault is fixed once.
- Receipts that were signed before still verify: every kind of receipt keeps its own prefix in the hash chains.
- Lists of test names that a trained model or a benchmark depends on stay where they are (`change-features.ts`,
  `eval-miner.ts`, `bench/`), because a change there would change what was measured.
- Functions that do the same in different words are not found by the check. A reviewer has to see those.
