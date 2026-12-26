# Merge record

Of 29 issues Shipwright tried in this repository since 2026-11-26, 4 merged with no help.
Made from public GitHub data on 2026-12-26 06:49 UTC. 0 issue(s) running now are not counted yet.
How it counts: [ADR-0056](https://github.com/sethdford/shipwright/blob/main/docs/adr/0056-the-merge-record-counts-every-try.md).

| Period | Tried | Merged with no help | Rate (95% interval) | Merged with help | PR open | Stopped or declined |
| --- | --- | --- | --- | --- | --- | --- |
| All | 29 | 4 | 14% (5 to 31%) | 12 | 2 | 11 |
| Last 30 days | 29 | 4 | 14% (5 to 31%) | 12 | 2 | 11 |
| Last 7 days | 20 | 3 | 15% (5 to 36%) | 11 | 2 | 4 |
| Harder issues, counted apart | 1 | 0 | 0% (0 to 79%) | 1 | 0 | 0 |

## Why the rest did not merge on their own

| Reason, from the last run | Issues |
| --- | --- |
| The run stopped at the build stage | 6 |
| The run stopped at the intake stage (reading the issue, making the branch) | 3 |
| The run stopped at the steward stage (getting the pull request's checks green) | 3 |
| The change is over the size limit | 2 |
| The change touches a high-risk file | 2 |
| The PR changed after its review (a fix round) | 2 |
| an agent resolved a conflict with main in this change | 1 |
| Multi-step state mutation omits rollback/compensation handling on mid-flight failure. Inject a failure after step 1 of 2: does state remain partially mutated? | 1 |
| The merge rule had no mutation score to go by | 1 |
| The mutation score was too low for the merge rule | 1 |
| the review questions a locked acceptance test: Locked test&#42;&#42; ( roi-days-validation.test.ts ): it matches the implementation. Errors go out through  ctx.io.err | 1 |
| The run failed before an agent started | 1 |
| The run stopped at the pr stage (opening the pull request) | 1 |

## Every issue

| Issue | First run | Result | Why | PR | Runs | Minutes | Cost at API prices |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [#9248](https://github.com/sethdford/shipwright/issues/9248) roi: --days takes a negative number and shows one day instead | 2026-12-26 | Opened a PR; not merged | the review questions a locked acceptance test: Locked test&#42;&#42; ( roi-days-validation.test.ts ): it matches the implementation. Errors go out through  ctx.io.err | [#9371](https://github.com/sethdford/shipwright/pull/9371) | [1](https://github.com/sethdford/shipwright/actions/runs/51903976183) | 25 | $1.74 |
| [#9339](https://github.com/sethdford/shipwright/issues/9339) cost show: print the average, trend and daily budget that the guide promises (as [#9344](https://github.com/sethdford/shipwright/issues/9344), [#9345](https://github.com/sethdford/shipwright/issues/9345), [#9346](https://github.com/sethdford/shipwright/issues/9346), [#9347](https://github.com/sethdford/shipwright/issues/9347)) | 2026-12-25 | Opened a PR; a person merged it | The change is over the size limit | [#9366](https://github.com/sethdford/shipwright/pull/9366) | [4](https://github.com/sethdford/shipwright/actions/runs/51821092049) | 166 | $11.32 |
| [#9320](https://github.com/sethdford/shipwright/issues/9320) retro: build stops runs: … still running after 10 min; waiting on 1 child process(es) or agent call(s): | 2026-12-25 | Merged with no help |  | [#9323](https://github.com/sethdford/shipwright/pull/9323) | [1](https://github.com/sethdford/shipwright/actions/runs/51778926678) | 39 | $2.96 |
| [#9321](https://github.com/sethdford/shipwright/issues/9321) retro: build stops runs: no acceptance test could be proven red for the right reason | 2026-12-25 | Opened a PR; not merged | Multi-step state mutation omits rollback/compensation handling on mid-flight failure. Inject a failure after step 1 of 2: does state remain partially mutated? | [#9324](https://github.com/sethdford/shipwright/pull/9324) | [1](https://github.com/sethdford/shipwright/actions/runs/51778900313) | 42 | $4.12 |
| [#9247](https://github.com/sethdford/shipwright/issues/9247) cost record: a token count that isn't a number is saved as 0 | 2026-12-25 | Opened a PR; a person merged it | The change touches a high-risk file | [#9305](https://github.com/sethdford/shipwright/pull/9305) | [1](https://github.com/sethdford/shipwright/actions/runs/51731572879) | 32 | $2.30 |
| [#356](https://github.com/sethdford/shipwright/issues/356) Add RL learning dashboard to shipwright cost show (as [#9296](https://github.com/sethdford/shipwright/issues/9296), [#9297](https://github.com/sethdford/shipwright/issues/9297), [#9298](https://github.com/sethdford/shipwright/issues/9298), [#9299](https://github.com/sethdford/shipwright/issues/9299)) | 2026-12-24 | Opened a PR; a person merged it | an agent resolved a conflict with main in this change | [#9301](https://github.com/sethdford/shipwright/pull/9301) | [4](https://github.com/sethdford/shipwright/actions/runs/51780542010) | 202 | $12.90 |
| [#9280](https://github.com/sethdford/shipwright/issues/9280) Acceptance tests that break the repo's own test rules are locked anyway | 2026-12-24 | Opened a PR; a person merged it | The change is over the size limit | [#9286](https://github.com/sethdford/shipwright/pull/9286) | [3](https://github.com/sethdford/shipwright/actions/runs/51627920225) | 92 |  |
| [#9277](https://github.com/sethdford/shipwright/issues/9277) retro: pr stops runs: ! &#91;rejected&#93;          HEAD -> feat/issue-119-daemon-pause-queue-on-claude-ses... | 2026-12-24 | Opened a PR; a person merged it | The change touches a high-risk file | [#9300](https://github.com/sethdford/shipwright/pull/9300) | [2](https://github.com/sethdford/shipwright/actions/runs/51652406648) | 105 |  |
| [#9246](https://github.com/sethdford/shipwright/issues/9246) cost show: a bad --period is silently replaced with another period | 2026-12-24 | Merged with no help |  | [#9272](https://github.com/sethdford/shipwright/pull/9272) | [1](https://github.com/sethdford/shipwright/actions/runs/51517257896) | 40 | $1.72 |
| [#357](https://github.com/sethdford/shipwright/issues/357) Add version display to sw-hello command | 2026-12-23 | Opened a PR; a person merged it | The run stopped at the steward stage (getting the pull request's checks green) | [#9255](https://github.com/sethdford/shipwright/pull/9255) | [1](https://github.com/sethdford/shipwright/actions/runs/51432564972) | 30 | $2.74 |
| [#119](https://github.com/sethdford/shipwright/issues/119) Daemon: Pause queue on Claude session/usage limit + auto-resume with fresh priority triage (configurable max resumes) (harder) | 2026-12-23 | Opened a PR; a person merged it | The run stopped at the pr stage (opening the pull request) | [#9263](https://github.com/sethdford/shipwright/pull/9263) | [4](https://github.com/sethdford/shipwright/actions/runs/51456820861) | 195 |  |
| [#9242](https://github.com/sethdford/shipwright/issues/9242) Detect Deno projects: deno test and deno fmt | 2026-12-23 | Merged with no help |  | [#9243](https://github.com/sethdford/shipwright/pull/9243) | [1](https://github.com/sethdford/shipwright/actions/runs/51330058061) | 67 | $2.67 |
| [#9236](https://github.com/sethdford/shipwright/issues/9236) Format Python candidates (ruff or black) before handoff | 2026-12-23 | Opened a PR; a person merged it | The mutation score was too low for the merge rule | [#9239](https://github.com/sethdford/shipwright/pull/9239) | [3](https://github.com/sethdford/shipwright/actions/runs/51314017505) | 107 |  |
| [#9230](https://github.com/sethdford/shipwright/issues/9230) Format Rust and Go candidates before handoff | 2026-12-23 | Opened a PR; a person merged it | The merge rule had no mutation score to go by | [#9234](https://github.com/sethdford/shipwright/pull/9234) | [3](https://github.com/sethdford/shipwright/actions/runs/51277892468) | 172 |  |
| [#9225](https://github.com/sethdford/shipwright/issues/9225) Stall report says "waiting inside shipwright itself" while the steward is waiting on CI | 2026-12-23 | Opened a PR; a person merged it | The PR changed after its review (a fix round) | [#9227](https://github.com/sethdford/shipwright/pull/9227) | [3](https://github.com/sethdford/shipwright/actions/runs/51245122173) | 103 |  |
| [#9222](https://github.com/sethdford/shipwright/issues/9222) Plan and design agents run out of turns and their work is dropped | 2026-12-23 | Opened a PR; a person merged it | The PR changed after its review (a fix round) | [#9223](https://github.com/sethdford/shipwright/pull/9223) | [1](https://github.com/sethdford/shipwright/actions/runs/51220012219) | 64 |  |
| [#9205](https://github.com/sethdford/shipwright/issues/9205) vitals (TypeScript): unique error count is always 1 because it reads a missing .signature field | 2026-12-22 | Opened a PR; a person merged it | The run stopped at the steward stage (getting the pull request's checks green) | [#9215](https://github.com/sethdford/shipwright/pull/9215) | [6](https://github.com/sethdford/shipwright/actions/runs/51199929084) | 163 |  |
| [#4121](https://github.com/sethdford/shipwright/issues/4121) vitals: unique&#95;errors reads a .signature field that error-log.jsonl never has | 2026-12-22 | Stopped | The run failed before an agent started |  | [6](https://github.com/sethdford/shipwright/actions/runs/51094391963) | 296 |  |
| [#4566](https://github.com/sethdford/shipwright/issues/4566) sw-tmux-status renders no stage for real pipelines; sw-test-all output can't be captured through a pipe | 2026-12-21 | Stopped | The run stopped at the build stage |  | [7](https://github.com/sethdford/shipwright/actions/runs/50984536986) | 488 |  |
| [#9074](https://github.com/sethdford/shipwright/issues/9074) feat(platform): add --markdown flag to shipwright capabilities for agent prompt injection | 2026-12-20 | Stopped | The run stopped at the build stage |  | [3](https://github.com/sethdford/shipwright/actions/runs/50866742798) | 617 |  |
| [#9060](https://github.com/sethdford/shipwright/issues/9060) fix(dashboard): pipeline rail is missing six TypeScript pipeline stages | 2026-12-20 | Stopped | The run stopped at the pr stage (opening the pull request) |  | [6](https://github.com/sethdford/shipwright/actions/runs/50728100329) | 113 |  |
| [#8948](https://github.com/sethdford/shipwright/issues/8948) fix(events): register strategic.issue&#95;refused in config/event-schema.json | 2026-12-19 | Stopped | The run stopped at the build stage |  | [1](https://github.com/sethdford/shipwright/actions/runs/50432583577) | 63 |  |
| [#8800](https://github.com/sethdford/shipwright/issues/8800) fix(build): agent clones leak in /tmp on failure paths | 2026-11-29 | Stopped | The run stopped at the intake stage (reading the issue, making the branch) |  | [1](https://github.com/sethdford/shipwright/actions/runs/46294101427) | 3 |  |
| [#8804](https://github.com/sethdford/shipwright/issues/8804) fix(state): pipeline state is written non-atomically | 2026-11-29 | Stopped | The run stopped at the intake stage (reading the issue, making the branch) |  | [1](https://github.com/sethdford/shipwright/actions/runs/46294080502) | 3 |  |
| [#8798](https://github.com/sethdford/shipwright/issues/8798) fix(pipeline): plan retry treats any long plan.md as success | 2026-11-29 | Stopped | The run stopped at the intake stage (reading the issue, making the branch) |  | [1](https://github.com/sethdford/shipwright/actions/runs/46292234368) | 3 |  |
| [#8803](https://github.com/sethdford/shipwright/issues/8803) fix(intake): holdout seal edits .gitignore, which lands in every pipeline PR | 2026-11-29 | Merged with no help |  | [#8839](https://github.com/sethdford/shipwright/pull/8839) | [1](https://github.com/sethdford/shipwright/actions/runs/46280640960) | 123 |  |
| [#8807](https://github.com/sethdford/shipwright/issues/8807) fix(intake): failed branch checkout is ignored | 2026-11-28 | Opened a PR; a person merged it | The run stopped at the steward stage (getting the pull request's checks green) | [#8837](https://github.com/sethdford/shipwright/pull/8837) | [6](https://github.com/sethdford/shipwright/actions/runs/46271065410) | 598 |  |
| [#8626](https://github.com/sethdford/shipwright/issues/8626) Org mode: retry&#95;counts keyed by bare issue number | 2026-11-28 | Stopped | The run stopped at the build stage |  | [4](https://github.com/sethdford/shipwright/actions/runs/46157944817) | 384 |  |
| [#8711](https://github.com/sethdford/shipwright/issues/8711) Flaky: bun-process-runner grandchild test uses machine-wide pgrep | 2026-11-27 | Stopped | The run stopped at the build stage |  | [5](https://github.com/sethdford/shipwright/actions/runs/46105916704) | 402 |  |
| [#8759](https://github.com/sethdford/shipwright/issues/8759) fix(cost): COST&#95;MODEL&#95;RATES default in pipeline-commands.sh is not valid JSON | 2026-11-26 | Stopped | The run stopped at the build stage |  | [8](https://github.com/sethdford/shipwright/actions/runs/46043634045) | 174 |  |
