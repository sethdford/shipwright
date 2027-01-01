# 0092. What a small issue does not wait for

Status: accepted
Date: 2026-12-27
Extends: [ADR-0047](0047-merge-follows-the-proved-rule.md), [ADR-0053](0053-adversarial-rounds-block-only-with-a-failing-test.md), [ADR-0060](0060-the-router-sizes-the-team.md)

## Context

The goal is ten minutes from a small issue to its merge. A run of issue 9248, which the router sized as small,
took 25 minutes. The build was three of them. The rest was waiting:

- 14.6 minutes for the checks of the pull request, the slowest of which was one part of the factory.
- One minute for a design that no one on the team was there to make: a small team has no architect. The rule
  that skips a design asks for a complexity below 3, and no run sets one, so it never applied.
- 38 seconds for the reviewer, and then 38 seconds for the agent that looks for faults. Both only read the same
  commit.

The next run, of issue 9398, took 20 minutes with faster checks, and showed two more:

- 80 seconds in the merge stage for mutation tests that the test stage had run on the same commit.
- 6 minutes for `claude-review`, by then the slowest check. It may only read, its output is hidden, and it left no
  comment or review on any of the last 40 pull requests. The run had already had its own review.

## Decision

1. **An issue that the router sizes as `xs` or `s` gets no design.** The plan stays, because its definition of done
   goes to the reviewer. When a person will approve the design the stage stays. A run that skips its gates, as
   on GitHub, asks no one, so there it goes too.
2. **The adversarial round asks its first question while the reviewers read.** The answer is kept with the run
   and the commit it is about. `compound_quality` uses it only when both still match, and asks again otherwise.
   Everything after the question stays where it was: the free engines and the diff audit come first, and only a
   test that fails, and that a second look finds fair, sends the change back.
3. **The checks share their work evenly.** The factory runs in eight parts that start with the scenarios of over 70
   seconds, one for each machine, and the run that moves to another machine has a machine of its own. The unit tests
   run in four processes at once, the scorecard leaves out those of `tools/`, which no command needs for its bar, and Lean, the packages and the Rust checkers are installed at once. Sonar's rules run beside the
   tests of the scorecard, not on the same machine.
4. **The merge rule takes the mutation score of the test stage** when the same process measured the same commit,
   diff, files and test command. The score is only in memory. It is not in an artifact, because the rule believes
   only what the pipeline measured itself (ADR-0047). A run that goes on elsewhere measures again.
5. **`claude-review` does not run on pull requests that a run opened** (`feat/issue-*`).
6. **A builder does not run the whole check.** It runs the tests of what it changed and the quick checks. The plan
   and the definition of done ask for no more, and the builder is told that this holds also where a guide does. The
   loop and the test stage run the test command after it, and CI runs the whole check on the pull request.
7. **A run starts on two machines, not three.** Triage itself first asks whether the issue is open, and does nothing
   for a closed one. Waiting for a machine that only asked this took 15 to 25 seconds.
8. **The builder's lint has Sonar's rules**, for the files that the change touches (`tools/assurance/sonar-changed.ts`).
   They had only the pull request to show themselves on, and a repair there starts all checks again.
9. **The acceptance tests are written while the plan is.** They come from the issue alone, and the plan is no part
   of what their writer reads. The build takes the outcome from memory, also when no test could be locked. This
   is only for a branch that holds nothing yet, and not when a person approves the plan or the build first.
10. **The steward looks every 10 seconds once at most three checks are left**, and every 30 before that. Each look costs
   requests, of which GitHub gives a repository 1,000 an hour.
11. **How long a dead daemon keeps its work is a setting**, `worker_lease_s`. It stays two minutes, and is 30 seconds in the
   two factory scenarios that kill a daemon: 90 of their 145 seconds were only this wait.
12. **A change describes itself in a file of its own**, in `changelog.d/`. A release gathers them into `CHANGELOG.md`.
   Most changes added a line at the same place of that file. `merge=union` (ADR-0049) resolves this for git, but GitHub
   ignores it, reports a conflict and lets nothing merge.
13. **The run writes generated files again after the build**, where it formats the change, when the repository has a
   `generate` script and marks files as `linguist-generated`. Nothing else that the script changes is kept.
14. **The run's own tests include the fast TypeScript unit tests** (`scripts/sw-ts-units-test.sh`, 3 to 7 seconds), and
   the ones that hold commands to their help. They ran only in the checks of the pull request.
15. **The build loop runs the repository's quick checks itself** when the engineer says it is done, and before the
    critic reads the change: the `check:build` script of `package.json`, here types, architecture rules and lint with
    Sonar's rules, about 9 seconds. A failure goes back to the engineer at most twice, because some findings are not
    the engineer's to fix. After that the checks of the pull request decide.
16. **The merge stage's mutation score is measured while the steward waits** for the checks of the pull request, when
    the merge rule needs one and the test stage did not measure that commit. It is dropped when the steward changes
    the commit or fails. It is still this process's own measurement, in memory, of exactly the commit that merges.
17. **A wrong version that loops for ever costs 30 seconds.** The limit of the locked tests is three times their own
    duration, at least 30 seconds, and after a test file that hung the others are not run.
18. **Every other check stays.** The assurance gate and the diff audit still come before the push.

## Consequences

- When the review refuses a change, the question was asked for nothing: at most $2, and usually far less. When
  the review adds tests, it is asked twice.
- Two calls can now be under way when the daily budget runs out, so a run can go over it by both.
- The first two issues that merged by themselves with this took 18 minutes (9402) and 15 minutes (9404), against 20
  and 21 before. The design still ran in both, because the template's gate counted although the run skipped it.
  Point 1 says so now. The run also no longer starts a machine to see that an issue may not be split.
- Of the 15 minutes of issue 9404 the build took 6, the checks 4, and getting started 2. Ten minutes need a
  shorter build as well.
- In all six runs of fresh issues whose builder's report was read (9398, 9399, 9401 to 9404), the builder ran
  `bun run check` or `check:fast`, which cannot pass in the sandbox, and then looked for the reason, some of them by
  running it on a copy of the base too. `AGENTS.md` now tells it which checks work there.
  That was not enough. The plan for issue 9414 still put the full check in the definition of done, so its builder
  ran it on the change and on the base. The agent took 7 minutes and the run 20. Point 6 is the answer to that.
- A fault that only the whole check finds now shows after the builder: in the loop, in the test stage, or on the pull
  request, where the steward repairs it.
- The first run with point 6, of issue 9415, had its pull request open after 6.5 minutes, against 16. Then a nested
  ternary that only Sonar's rules refuse, and two tests that fail now and then, took two repair rounds, 14 minutes
  and the merge without a person. Point 8 is for the first of them.
- With points 6 and 7 the run of issue 9416 took 13 minutes. Its builder worked for 37 seconds. The checks took
  3.8 minutes, and the scorecard was the last by half a minute. A round of more tests, because the review named two
  gaps, took 2.3 minutes. It waited for a person because of a misread sentence in the review.
- The run of issue 9417 merged alone after 13.3 minutes with points 3, 6, 7 and 8. The checks took 3.8 minutes, the
  acceptance tests 2.2 because the first ones were too strict, and the plan 0.9. Points 9 to 11 and the rest of
  point 3 are the answer to that.
- The run of issue 9453 had its pull request open after 6.5 minutes, with points 9 to 11. Another change was merged while
  its checks ran, and the changelog was in conflict. The merge, checks from the start and a second review made it
  12.7 minutes. Point 12 is the answer to that.
- The run of issue 9454 had all of this up to point 11, met no conflict, and merged alone after 8.7 minutes.
- The run of issue 9455 took 26. A help text changed and two pages made from it did not, so the review and then the
  critic sent the change back. A unit test then failed on the pull request. Points 13 and 14 are the answers.
- The engineer of issue 9457 was told to run the lint, and ran only a part of it. Its pull request failed on a
  regular expression that Sonar's rules refuse, and the repair took 3 minutes before the checks could start again.
  Point 15 finds it on that same commit.
- The run of issue 9508 took 32 minutes. Mutation tests took 4 of them in the test stage and 5 in the merge stage,
  because one wrong version looped for ever. Points 16 and 17 are the answers.
- When the plan fails or is refused, the acceptance tests were written for nothing. That costs well under a dollar.
- The loop's critic still waits for the loop's test gate. Both work in the same folder, so a critic that tries
  something would change what the tests see.
- A person who names a branch `feat/issue-*` gets no `claude-review` either.
