# Public benchmark: Shipwright against plain Claude Code

Does Shipwright solve more real issues than Claude Code by itself, and what does a solved issue cost? This page holds
the rules. They were written before any run with a real model, and every result is published by them, also when
Shipwright loses. Why it is done this way: [ADR-0093](../adr/0093-a-public-benchmark-with-its-rules-written-first.md).

**Status: no measured run yet**, and none is planned. Its results would stand at the end of this page. In the pilot plain Claude Code
solved 8 of 10 tasks and Shipwright at best 6: [pilot-results.md](pilot-results.md).

## The tasks

[SWE-rebench](https://swe-rebench.com) takes merged pull requests of public repositories each month. A task is the
issue's text and the repository as it was. The benchmark's own hidden tests and grader decide what is solved.

| | Measured | Pilot |
| --- | --- | --- |
| Dataset | `swe-rebench-11-2026`, version `2026-11` | `swe-rebench-07-2026` |
| Tasks | all 100: 28 Rust, 26 TypeScript, 17 Go, 16 Python, 13 Java | 10, two for each language, drawn at random (`tools/benchmark/pilot-tasks.txt`) |
| Used for | the result | finding faults and what a try costs. Its results never count |

The measured pull requests were made from July to October 2026, after the model's training data ends in June.

**What was seen before.** Shipwright was tried on tasks of the July set, and its faults were fixed there. Of the
measured set, the tools in ten container images and the grader's build and test commands of all tasks were looked at, to see
which build tools occur. No issue text, fix or hidden test of it was read. When a measured run shows a fault in
Shipwright, the fix does not change that result; a new month's tasks would measure it.

## The contestants

| | Shipwright | Plain Claude Code |
| --- | --- | --- |
| Started with | `shipwright pipeline start --goal <issue> --local --headless --skip-gates` | one prompt, the issue's text, in Harbor's own Claude Code agent |
| Rights | its own sandbox and permission rules | every tool that works without a person, on every file |

`--skip-gates` leaves out the questions to a person, whom the benchmark does not have. No check of a change is skipped.

The same for both:

- Model `claude-opus-5-5` for every call, effort `high`, Claude Code 2.1.358.
- 100 minutes for a try, 4 CPUs and 12 GB of memory. The benchmark's own limits are 50 minutes, 1 CPU and 4 GB, so these
  results are **not comparable with its leaderboard**, only with each other.
- No network but the model's own addresses, and no web tools. Both know those addresses from the start, because on some
  machines the closed network never answered a question for them. The packages of Go and Rust projects are fetched
  before the clock starts, because some images lack them.
- The same machines, in the same job, taking turns at who goes first.

One difference is needed: Shipwright's container is allowed to start a sandbox, because its agents refuse to work
without one. That sandbox only takes rights away. On Ubuntu, run
`scripts/ci/agent-sandbox-setup.sh` on the machine first: Ubuntu keeps the sandbox from starting, in containers too.

## What counts

- **Solved** is what the benchmark's grader says, and nothing else.
- Shipwright delivers only finished runs. A run that stops, or runs out of time, hands in nothing and counts as not
  solved. Plain Claude Code's checkout is graded as it stands, also when its time is up.
- A try is **broken** when the account, the network or the machine failed, and not the contestant. It is played again, up to
  three attempts in all. Every broken try is in the report. A task without a valid try of both is left out for both, and named.
- The number of tries for each task is set together with the budget, before the first measured run, and is written here.
  It is never raised because of a result. When the budget or the account's limit stops a run, it goes on later from
  where it was; if it cannot, the result says how much of it was played.
- Cost is the list price of all model calls of a try, solved or not. **Cost per solved issue** is all of a
  contestant's cost divided by the tries that it solved.

### Ready to merge

A second number, added on January 1, 2027, before any measured run ([ADR-0106](../adr/0106-the-gates-publish-their-errors.md)).
The hidden tests do not see everything that keeps a change from being merged. A solved try is **ready** when

- a test came with the fix, and
- the change holds no secret, conflict marker, debugger call, leftover file or weakened test.

A program asks this of every contestant's saved change in the same way. Of July's 111 reference fixes with their tests, 109 are ready.
The report shows the share of ready tries, the tasks where **every** try was ready, and what kept solved tries from it. When the change of a solved
try was not saved, nothing is scored. This number decides none of the claims below, and it does not say that a person
would like the code.

## What is claimed

Ranges are 95% intervals from 10,000 resamples of whole tasks, so several tries at one task do not pass for more evidence.

| Claim | Needs |
| --- | --- |
| **Shipwright wins** | Its range of solved issues lies wholly above the other's |
| **Shipwright is ahead** | The ranges overlap, but the difference task by task is above zero in its whole range |
| **No difference shown** | Neither |

The same words apply to plain Claude Code the other way round.

**What this can show.** Plain Claude Code with this model solves 68% on the benchmark's leaderboard. We simulated
100 tasks for several true leads:

| True lead | Wins, 1 try | Ahead, 1 try | Wins, 3 tries | Ahead, 3 tries |
| --- | --- | --- | --- | --- |
| +5 points | – | – | 0% | 48% |
| +10 points | 7% | 59% | 10% | 95% |
| +15 points | 38% | 89% | 77% | 100% |
| +20 points | 83% | 99% | 100% | 100% |

So a win needs a lead of about 15 points, and "no difference shown" does not mean that there is none.

## Other arms

What is compared, and when it stops, is in [comparisons.md](comparisons.md).

These answer which stages of Shipwright earn their cost ([ADR-0098](../adr/0098-a-thin-build-with-every-check-outside-it.md)).
They play the `learning` set: 50 tasks of July, drawn at random from the 101 that are not in the pilot
(`tools/benchmark/learning-tasks.txt`). Their results never count for the comparison above.

| Arm | Stages |
| --- | --- |
| `shipwright-thin` | intake, one agent session, the project's tests |
| `shipwright-thin-review` | the same and a review |
| `shipwright-thin-locked` | the same as thin, with acceptance tests that are written and locked first |
| `shipwright-thin-attack` | the same as thin, and an agent that tries to break the change with tests that are then run |

Another arm has nothing of Shipwright in it. `plain-pi` is [Pi](https://github.com/badlogic/pi-mono) 1.12.0, a small harness of another
maker, with the same model, effort, machine and closed network as plain Claude Code. It answers whether Shipwright stands on the right harness.
Pi has no permission rules: it may run every command in its container. It signs in only with an API key, in `BENCH_PI_API_KEY`; the workflow takes the secret `ANTHROPIC_API_KEY` for it.

An arm of Shipwright always hands in its change, as plain Claude Code does, also when its run failed. It says separately whether it
vouches for the change, and the report shows how often that word was right. Everything else is as above.

```bash
bun tools/benchmark/run.ts ~/bench/learning/tasks ~/bench/jobs ~/bench/shipwright.tar.gz --tries 1 --budget 50 \
  --contestants plain-claude,shipwright-thin
```

The workflow takes the same names in `contestants`, and ignores them for the measured set.

The graded changes also teach the verifier ([ADR-0099](../adr/0099-transcripts-stay-private-and-a-verifier-earns-its-word.md)):

```bash
bun tools/verifier/steps.ts ~/bench/jobs/*/                      # what the agents did, as numbers
bun tools/verifier/controls.ts ~/bench/pilot/tasks ~/bench/known ~/bench/pilot-jobs/*/   # changes whose worth is known
bun tools/verifier/opinions.ts ~/bench/all-tasks ~/bench/jobs/*/ --controls ~/bench/known --budget 80   # spends money
bun tools/verifier/train.ts ~/bench/jobs/*/                      # whether it may be believed
```

`~/bench/all-tasks` holds the tasks of both sets, because the reviewer reads the issue of each known change too.

## Run it

Only a person starts it: the workflow [Public benchmark](../../.github/workflows/public-benchmark.yml) spends from
the account behind `CLAUDE_CODE_OAUTH_TOKEN` and stops at the budget it is given. Each of its 20 parts gets its tasks' share
of the budget and starts no new try after 3.7 hours. To go on, start it again with the number of the earlier run.

On your own machine, with Docker, [Harbor](https://harborframework.com) 0.31.0 and Bun. Install Harbor
with `pip` in a virtual environment: with `pipx` it does not find the contestants.

```bash
bash tools/benchmark/get-tasks.sh pilot 1/1 ~/bench/pilot       # or: learning, measured
bun tools/benchmark/bundle.ts ~/bench/shipwright.tar.gz         # packs the last commit
bun tools/benchmark/run.ts ~/bench/pilot/tasks ~/bench/jobs ~/bench/shipwright.tar.gz --tries 1 --budget 50
bun tools/benchmark/report.ts ~/bench/jobs
```

`bun tools/benchmark/rehearse.ts <bundle> <task>…` plays whole tasks for free: a scripted model hands in the
known fix, so it shows whether a contestant gets through the container, the closed network and the grader. It says nothing
about how many issues Shipwright solves. It also prints how much each contestant sent to the model, which shows the size of a harness's own rules
and tools. Compare that only between the plain ones: they get the same scripted answers.
