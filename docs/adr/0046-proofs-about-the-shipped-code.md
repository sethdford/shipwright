# 0046. Proofs are about the code that runs

Status: accepted
Date: 2026-12-22
Extends: [ADR-0035](0035-shipwright-v10-se3-verified-reference-monitor.md), [ADR-0039](0039-v14-lean4-and-machine-level-tcb.md), [ADR-0040](0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md)

## Context

Shipwright calls itself formally verified, but none of its proofs mentioned its own code:

- The Lean theorems were about models written by hand. The fence model had no expiry and no finished
  state, which the real check has.
- The six built-in Z3 theorems were copies of the rules. `BUDGET-001` assumed `spent + est <= cap` and
  asked whether `spent + est > cap`, so it held whatever the code did.
- The Lean statements that the Rust checker re-checks are identities such as `P → P` with names such as
  `fence_live_epoch_refl`.

A bug in any safety rule would have left every proof green.

## Decision

1. **One small file holds the rules.** `src/shared/kernel/verified-core.ts` has the decisions that
   production calls: lease check, lease claim and epoch (SQLite and Postgres queues), daily budget,
   proof and patch gates and the merge verdict (PCC kernel), auto-merge (`trust`), the agent tool-call
   monitor, and the data-flow check. Since December 22 also: how often an issue may start, which
   pipeline stage runs next, and when an agent's patch may enter the trusted checkout.
2. **Lean and SMT are generated from it.** `bun run proofs:gen` translates it. The translator accepts only
   functions that return one expression over whole numbers and booleans, and refuses everything else.
   `proofs:check` in CI, and `prove lean` itself, fail when the generated file is stale.
3. **Theorems are about behavior over time.** For example, once another worker has claimed the work, the
   previous one is refused forever, whatever any clock says; and after an edit, completion is refused
   until a test run passes, whatever calls come in between.
4. **CI attacks the proofs.** `bun run proofs:mutants` makes every small wrong version of the rules (209
   today) and requires each one to break a theorem. It also compares the TypeScript and Lean versions on
   about 28,000 inputs.
5. **Names say what is proved.** `CicExportable.lean` is labeled as test data for the checker. The older
   models stay and are labeled as models.

## Where the rules run

The lease rule guards every durable write. The budget rule runs before dispatch. The monitor guards the MCP
server, not the tools that a pipeline agent uses inside its sandbox. The data-flow rule runs in `guard` and
in the gate before a PR. The merge verdicts are what `pcc verify` and `trust` report. Since
[ADR-0047](0047-merge-follows-the-proved-rule.md) the pipeline's `merge` stage also follows the auto-merge
verdict, after its checks are green.

The retry rule decides in the daemon, for each failure and again before each start. The stage rule picks
every next stage of a pipeline. The patch rule decides on every patch that the TypeScript pipeline brings back
from an agent's clone; `patch-handoff.sh` collects its facts and checks again right before it applies.
The theorems about them: an issue starts at most `1 + max_retries` times and never more than four, plus once
for each kill of the daemon; no stage runs before every stage above it is complete, skipped or switched
off, a pipeline ends only after all of them, and after a repair every check runs again; no patch lands with
something the judge refuses, over a budget, or made for other code than what is there.

## What is not proved

- The callers. That a daemon refuses an issue it already works on, that the judge finds what it looks for,
  that the queue really writes the epoch it computed, that SQL transactions isolate, and that
  a tool call is classified correctly are tested, not proved.
- That the evidence is true. The merge rule needs passing tests; it can't know whether the tests are good.
- That one side effect runs once. It rests on a unique key in the database.
- The rest of the code base, the model's output, Bun, SQLite, Postgres, Lean and the translator. The input
  comparison lowers the risk of a translator bug and does not remove it.
- Numbers outside the safe integer range. Callers refuse them or compare as false.

## Consequences

- A change to a rule needs `proofs:gen`, and a proof when it changes a promise.
- Proving found one bug: the monitor did not count an edit that named no file, so work could be completed
  without a test run. Budget arithmetic now uses millionths of a dollar, and an amount that is not a
  number blocks the run instead of slipping through.
- The CI check job takes about a minute longer.
