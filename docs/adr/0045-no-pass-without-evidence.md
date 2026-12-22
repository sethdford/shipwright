# 0045. A check that checked nothing does not pass

Status: accepted
Date: 2026-12-22
Extends: [ADR-0031](0031-v7-zero-human-code-review-pcc.md), [ADR-0037](0037-v12-verified-autonomy-singularity.md), [ADR-0044](0044-trusted-receipt-seals.md)

## Context

Several checks reported success without looking at the change or the file in front of them:

- The PR stage's v8 step judged a boundary probe whose answers were written in the code ("egress
  blocked", "no exposed secrets"). Its v9 step fuzzed a constant function, scored invented experience and
  trace data, and compared two fixed sum functions. Neither read the diff for danger, so a change that
  added `rm -rf /` got a pass from both.
- The proof-carrying change kernel rejected almost every run, because nothing in the pipeline writes the
  reports it reads. The verdict was printed and ignored.
- `verify` without a file ran the built-in demo and printed PASS in 11 v16 and v17 commands, and demo runs
  counted as proofs on the dashboard. `data verify` passed `{}`, and `prove --cve` printed "PROVED (0/0)".
- Most of the MCP tools for v16 and v17 judged built-in samples whatever the caller sent.
  `shipwright_pcc_verify` always answered `ALLOW_ZERO_HUMAN_MERGE`.
- `guard check` allowed `rm -rf /`, and allowed any unknown `--kind`.

## Decision

1. **Three outcomes, not two.** A check passes, fails, or was not run. "Not run" is said in words, exits
   non-zero when the user asked for the check, and never counts as proof.
2. **Sample data only under `demo`.** `refuseWithoutInput` (`src/shared/kernel/sample-data.ts`) enforces it
   in the commands. MCP tools throw when a required input is missing. Demos add nothing to telemetry.
3. **The PR stage runs only engines whose inputs it has.** The v9 step and the v8 boundary and selective
   verdicts are removed from it. The engines stay as commands.
4. **Destructive commands stop the PR.** Lines a change adds are scanned for commands that wipe a disk, the
   root, a system folder or the home folder. `guard check` uses the same list.
5. **Proof-carrying change: contradiction blocks, absence is reported.** A report that contradicts the
   change (counterexample, unsatisfiable spec, known vulnerability, behavior drift) stops the PR. Missing
   reports are listed in the PR body with "not proven; the merge rule decides whether a person must review it".
   A report counts only if its `commitSha` names the commit under review, because reports stay in the
   artifact folder between runs.

## Consequences

- Scripts that relied on `verify` without a file must call `demo`.
- MCP clients must send their data. The tools that build a Z3 problem return it with "not solved here".
- The deny list is not a sandbox. It misses commands built from variables or at run time, and it sees only
  the part of the diff that the pipeline loads. The agent sandbox remains the real limit.
- Until the pipeline writes spec, coverage, replay and mutation reports, no run can earn a merge without a
  person.
