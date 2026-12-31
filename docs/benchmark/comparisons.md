# Four comparisons that wait for a budget

Each has its arms, its main number and its stop line written here before the first paid run. They spend money, so a
person starts them. The costs are estimates from the July pilot: plain Claude Code about $1.10 a try, and the thin arm is
assumed to cost up to twice that.

## 1. Is the thin core at least as good as plain Claude Code?

| | |
| --- | --- |
| Arms | `plain-claude`, `shipwright-thin` |
| Tasks | the 50 of `learning`, once each |
| Main number | share of tasks solved, thin minus plain, with its 95% range |
| Goes on when | the range does not lie wholly below zero, and thin solves at most 2 tasks fewer |
| Stops when | thin solves 3 tasks fewer or worse: read the lost ones before anything else is played |
| Costs | about $165; the budget stops it at $200 |

```text
Public benchmark: set=learning, tries=1, budget=200, contestants=plain-claude,shipwright-thin
```

50 tasks can show that thin is clearly worse. They cannot show that it is equal: the range will be about 15 points wide
on each side. Then one stage is added at a time (`shipwright-thin-review`, `shipwright-thin-locked`,
`shipwright-thin-attack`). A stage stays only
when it solves more, or when its word is right clearly more often. The best arm is played again on tasks that did not
choose it.

## 2. Is the verifier's word worth anything?

It needs graded changes, and comparison 1 makes about 100 of them. The reviewer gets up to 13 short questions for each,
which is about $0.50 (a guess: nothing was measured yet). Six known changes come first in each round of 30.

| | |
| --- | --- |
| Main number | how much less it misses than size and tests alone, on repositories it never saw |
| Stops, or decides | by the rules of [ADR-0099](../adr/0099-transcripts-stay-private-and-a-verifier-earns-its-word.md), which `train.ts` applies |
| Void when | the reviewer cannot tell the known right changes from the known wrong ones; that costs about $3 to find out |
| Costs | about $60 for the scores; the budget stops it at $80 |

The commands are in [public.md](public.md#other-arms). A set that chose a threshold or a feature is used up: the final
word comes from tasks that were used for nothing else (`--final`), and `train.ts` takes such a set once.

## 3. Do lessons help?

Every run that a lesson fits is drawn by itself: one in five goes without
([ADR-0048](../adr/0048-lessons-from-repaired-failures.md)). Since ADR-0096 the draws outlive the machine, so ordinary
runs fill both groups.

| | |
| --- | --- |
| Arms | runs that were given a lesson, and runs that a lesson fitted but went without |
| Main number | share of runs that finish, from `shipwright memory ab-report` |
| Ends when | both groups have 20 runs |
| Stops when | runs with lessons finish less often: `SHIPWRIGHT_RUN_LESSONS=off` |
| Costs | nothing beyond the runs that happen anyway. Filling it on purpose takes about 100 runs, because only one in five goes without |

## 4. Is Claude Code the right harness to build on?

Shipwright starts Claude Code for every agent. [HarnessTax](https://arxiv.org/abs/2612.05657) ran the same models in
several harnesses: success hardly differed, and Pi, which has four tools and a short prompt, cost least. That was with
other tasks, so it is a reason to measure and not a result for Shipwright.

| | |
| --- | --- |
| Arms | `plain-claude`, `plain-pi` |
| Tasks | the 50 of `learning`, once each. `plain-claude` is not played again: name the run of comparison 1 in `continue_run` |
| Main number | cost per solved task, Pi divided by Claude Code |
| Goes on when | Pi solves at most 2 tasks fewer and its cost per solved task is at most 70% of the other's. Then a thin Shipwright arm on Pi is worth building |
| Stops when | either is not so: Shipwright stays on Claude Code |
| Costs | about $55 if Pi costs as much as Claude Code; the budget stops it at $70 more than comparison 1 spent |

As in comparison 1, 50 tasks cannot show that the two solve equally many. Pi needs an API key of its own in the secret
`BENCH_PI_API_KEY`, because a Claude subscription is for Claude Code. No other contestant gets that key.

A free rehearsal on `docker__docker-agent-2992` (December 31, 2026) shows where a difference could come from. With its
first question Claude Code 2.1.358 sent 62 KB, and Pi 1.12.0 sent 12 KB: their own rules and tools, and the same issue.
Those are characters and not dollars, and most of them are cheap to repeat.
