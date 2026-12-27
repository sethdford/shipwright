# 0093. A public benchmark with its rules written first

Status: accepted
Date: 2026-12-27
Extends: [ADR-0013](0013-head-to-head-benchmark.md)

## Context

`shipwright bench` compares Shipwright with bare Claude Code on tasks that this project picks. Nobody outside has a
reason to believe that. The question needs tasks and a grader that others made, that the model has not seen,
and that Shipwright was not tuned on.

## Decision

1. **SWE-rebench, one month's tasks.** Its pull requests are newer than the model's training data, it covers five
   languages, and its images and grader are public. SWE-bench Verified is older than the models and only Python.
2. **The rules are written down before the first run** in [docs/benchmark/public.md](../benchmark/public.md): model,
   limits, what counts and which words a result allows. The result is published either way.
3. **One month to learn on, another to measure.** Faults are found and fixed on July's tasks. November's are played once.
4. **Shipwright runs as a person starts it**, inside the task's container, with its sandbox and all its checks. It is not
   given a benchmark mode. A run that does not finish hands in nothing.
5. **Plain Claude Code gets every tool without skipping permission checks.** Harbor's default turns them off; no agent of
   this project runs that way, and with the allowlist it loses nothing that a task needs.
6. **Two claims, both strict.** "Wins" needs ranges that do not overlap. "Ahead" needs a paired difference above zero, which
   finds smaller leads. Resampling goes by task, because tries at one task are not independent.
7. **A person starts it and gives the budget.** The runner stops at the budget and can go on later.
8. **A rehearsal costs nothing.** A scripted model hands in the known fix, and the real container, network rules
   and grader do the rest.

## Consequences

- The rehearsals ran Shipwright on projects unlike this one, and it could not finish most of them. These are fixed for
  everybody:
  - Agents and test runs could not reach compilers and caches that a machine keeps elsewhere (`CARGO_HOME`,
    `GOCACHE`, `GRADLE_USER_HOME` and others), and Gradle could not start in either sandbox.
  - A formatter that touches the whole repository made files outside the change dirty. They are put back.
  - Tests in a copy of a Python project loaded the original code through an editable install.
  - Test files that could not even start on the base counted as failures of the change.
  - The loop ran the base's tests together with the new acceptance test. In Rust that does not compile there, so no test
    ran and every old failure looked new. The base also had less time than the change, and was built again each round.
  - An acceptance test in Go or Java ran with every other test of its package, and was judged by their output.
  - Maven and Gradle projects had no test command. What stops a module or the whole build is now named, and forgiven
    only when the base stops for the same reason. A passed Gradle test counts also when only its coverage report fails.
  - Git older than 2.40 failed in the middle of a run. Now the run says so before it starts.
- `tools/benchmark/contestants.py` is the one Python file: Harbor loads its agents as Python classes.
- The results cannot be put on the leaderboard: both contestants get more time and a bigger machine than it allows.
