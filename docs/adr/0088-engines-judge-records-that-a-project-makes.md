# 0088. The engines that can judge a real change run in `compound_quality`

Status: accepted
Date: 2026-12-27
Extends: [ADR-0045](0045-no-pass-without-evidence.md), [ADR-0053](0053-adversarial-rounds-block-only-with-a-failing-test.md)

## Context

v19 added twenty engines behind `shipwright moonshots`. No stage of the pipeline used them, and they ran only on
built-in samples. Each engine was looked at with one question: what real input does it need, and does a run have it?

## Decision

1. **Contracts, hardware and firmware are checked without a setting.** When a change touches Solidity, Verilog or
   `no_std` Rust, the engine reads those files as they are now and as they were on the base. Only a finding that the
   change adds stops it. Tests and vendored code are left out.
2. **A project can turn on four more: `ledger`, `ai_app`, `shadow` and `locks`.** Its `evidence_cmd` runs the way its
   tests run and prints a record as one line of JSON. The template sets the limits; the record cannot.
3. **No usable record is a failure**, never a pass: a command that fails, a missing or empty record, or a wrong field.
4. **Settings that cannot work stop the run at its start**, before it spends anything.
5. **They run before the adversarial round**, because they are free and exact. What they find goes back to the build
   like a failed test. After a steward fix they run again (ADR-0087).
6. **The source checks read one function or clocked block at a time.** They read a whole file as one piece before, so
   a write in another function counted as reentrancy. The rule about a missing reset (RTL-02) is gone: a
   datapath without a reset is normal.
7. **The other engines stay out of the pipeline**, for the reason given here:

| Engines | Why no stage uses them |
| --- | --- |
| Remote attestation, witness quorum | They need signatures of real hardware and of independent witnesses |
| Execution trace proof, Linux kernel policies, air-gapped mode | They describe a machine or a proof that a run does not have. The sandbox limits agents today |
| Verified core extraction | The pipeline already asks the proved rules themselves (ADR-0046) |
| Search for breaking inputs | It needs the paths of the code as formulas. The adversarial round tries real tests on the real code |
| Planned rollbacks | The `monitor` stage watches a deploy and can roll it back |
| Spec questions | They compare words, and such questions do not hold a run (ADR-0077) |
| Model router | Runs are routed by ADR-0014 |
| Map of what a change affects | Reviewers search the repository themselves, and a longer map did not help them (ADR-0086) |
| Release trains, migration plans | They plan several pull requests; a run makes one. `decompose split` cuts big work (ADR-0064) |
| Delegated permissions, trust feed | They are for other organizations and readers, not about a change |

### The records

Money is in whole cents. Scores and rates are between 0 and 1. A name with `?` may be left out.

- `ledger`: a list of `txId`, `idempotencyKey`, `preparerId`, `approverId?` and `legs`, each with `account`, `side`
  (`debit` or `credit`) and `amountCents`.
- `ai_app`: one object with `releaseId`, `baselineEvalScore`, `candidateEvalScore`, `candidateCostPer1kUsd`,
  `candidateP95LatencyMs`, `datasets` (`datasetId`, `sensitivity`: `public`, `internal` or `pii-restricted`,
  `redacted`, `targetSink`: `external-llm`, `internal-vpc-llm` or `airgapped-local`) and `redTeamProbes` (`probeId`,
  `category`: `prompt-injection`, `pii-exfil`, `tool-hijack` or `jailbreak`, `resisted`).
- `shadow`: a list of `requestId`, `route`, and for both `baseline` and `candidate`: `…Status`, `…BodyCanonical`,
  `…LatencyMs` and `…SqlPlan?` (`index_scan`, `index_only_scan`, `seq_scan` or `nested_loop`).
- `locks`: a list of `name` and `workers`, each with `workerId` and `steps`: `op` is `acquire` or `release` with a
  `lock`, or `critical` with a `section`.

## Consequences

- `bun run factory wrong-ledger` and `unsafe-contract` play it with real git, sandbox and pipeline: a fault that every
  test misses is refused once, repaired and merged. With the engines taken out, the wrong booking was merged
  and the unsafe contract became a pull request that nothing had objected to.
- The code under test makes its own record, so a record shows mistakes, not bad intent. The reviewers and the merge
  rule are still there for that.
- A lock model is only as good as the project's description of its locks.
- The source checks look at text. They miss a call that hides behind another function, and are no audit.
