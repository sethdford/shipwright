# 0090. Commands that no run uses are removed

Status: accepted
Date: 2026-12-27
Supersedes in part: the commands of ADR-0024 to ADR-0043 and of v19 that are listed below

## Context

Shipwright had 143 commands. Most of them came with a release that added engines, and each has to pass the same
checks, tests, tour and scorecard as the commands that deliver work. Whether they help was measured, not guessed:

- The logs of about 45 real pipeline runs, and a recorder in the practice runs (`bun run factory`), show which
  commands a run starts itself: `acceptance`, `vitals`, `env`, `loop`, `daemon`, `pipeline` and `cost`.
- Workflows, hooks, the installer and the dashboard start about 25 more.
- 26 adversarial rounds in real runs asked the proof engines for faults. They found none.
- Every real run said `PCC: 1 of 8 merge gates passed`. The merge followed its own rule (ADR-0047), so the eight
  gates decided nothing.

## Decision

1. **72 commands are removed**, with the code and the tests that only they used.
2. **71 stay**: what a run, a workflow, a hook, the installer or the dashboard starts, what a person needs to
   set up, watch, steer or undo a run, and one way to do each kind of proof (`prove`, `redteam`, `mutate`, `trust`).
3. **A removed name still answers.** `shipwright <name>` says that it was removed and what to use instead, and exits 1.
4. **What a run checks does not change.** The engines that `compound_quality` uses (ADR-0088), the merge rule, the
   safety gates and the adversarial round keep their code.
5. **A new command needs a caller or a person who asked for it.** An engine without either belongs in a branch.

| Why | Commands |
| --- | --- |
| Proofs and policies that ran on samples or by hand (27) | `autopilot` `boundary` `campaign` `chaos` `compose` `comply` `contract` `data` `enclave` `escalate` `exception` `guard` `iac` `immune` `mesh` `migrate` `moonshots` `ops` `pcc` `protocol` `runtime` `satisfix` `shadow` `sre` `supply-chain` `twin` `zk` |
| Experiments in self-improvement (5) | `evolve-harness` `harness` `otel-compile` `rules` `self-play` |
| A second way to do what a run does (15) | `checks` `context` `decide` `diff-verify` `intelligence` `merge-train` `oversight` `pipeline-composer` `pm` `progress` `recruit` `spec` `steward` `triage` `verify` |
| Another view of runs and costs (11) | `activity` `discovery` `feedback` `instrument` `lead` `mission-control` `otel` `public-dashboard` `roi` `stream` `trace` |
| Side tools (14) | `architecture` `canary` `changelog` `ci` `deploy` `evidence` `fuzz` `github` `hello` `reaper` `repomodel` `stall-detector` `testgen` `tracker` |

## Consequences

- A script that calls a removed command stops with exit code 1 and a message. Version 20 still has all of them.
- `verify train` is gone, so nothing fits the merge verifier (ADR-0012) again. It uses the model saved in the state
  folder, or its starting values.
- `prove attest` seals an answer about the Linux sandbox, so that check stays as `prove sandbox`. It was `guard sandbox`.
- Prompts keep their brief from the repository model (ADR-0016). Its own MCP server is gone; no run had started it since
  the pipeline moved to TypeScript, and the agent policy no longer allows it.
- The MCP server offers 8 tools, `demo` has 12 checks, and the dashboard has no cards for v5 to v9 and v16 to v19.
- The merge rate must not drop. The next record of 20 fresh issues shows it: at least 16 must merge without help.
- The records of the removed engines stay, because they say why the engines were built.
