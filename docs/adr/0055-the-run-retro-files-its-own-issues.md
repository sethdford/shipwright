# 0055. The run retro files its own issues

Status: accepted
Date: 2026-12-23

## Context

The pipeline got from "fails somewhere" to "opens a green PR" one retro at a time: a person read why a run
stopped, filed an issue for the cause, and the pipeline fixed it (#9222, #9225, #9230, #9236). Each step was the
same: read the run's last stage and reason, group runs that stopped for the same reason, write an issue with
acceptance criteria. `shipwright retro runs` already groups the reasons, but in CI it saw nothing: the TS
pipeline writes `pipeline.completed` into the run's own database, which ends with the runner.

Filing issues without a person is a side effect on GitHub. A bug in the retro, or a cause the pipeline cannot
fix, could flood the queue or loop.

## Decision

1. **Each run leaves its outcome.** The pipeline writes its `pipeline.completed` event (outcome, failed stage,
   first 300 characters of the reason, PR) to `.claude/pipeline-artifacts/run-outcome.json`, and the pipeline
   workflow appends it to the shared `events.jsonl` before it persists state.
2. **`retro runs --file` files an issue for each fixable cause** of the runs in the window: labels `shipwright`
   and `retro`, a `shipwright-retro` marker with the cause's id, the reason quoted as text. A cause stopped by the
   account or the network (`infra_blocked`) is not fixable.
3. **Every filing passes the intake gate** (`intake check` rules: cap on open auto-filed issues, no duplicate
   title), runs under a lease with a fence, and goes through the fenced GitHub writer with an idempotency key
   (F10). At most 3 issues per call, and none while 3 `retro` issues are open.
4. **It runs on its own:** `shipwright-retro.yml`, once a day over the last 24 hours, so at most 3 issues a day.
   The repository variable `SHIPWRIGHT_RETRO=off` stops it. Without `--file` the command only reports.
5. **The pipeline does the rest.** The scheduled dispatcher picks the issue up, and the merge rule
   ([ADR-0047](0047-merge-follows-the-proved-rule.md)) still decides whether its PR merges or waits.
6. **Shipwright never loosens itself unattended.** A change to a shell script, anything under `.github/`,
   `scripts/ci/`, `lean/` or `src/shared/kernel/` (the proved core), or a file whose name speaks of gates, intake,
   the breaker, merge, the steward, proofs, receipts, trust or the retro counts as high-risk, so its PR always
   waits for a person. So do PRs over 150 lines or 6 files and PRs the steward had to fix, as before (until ADR-0087).

## Consequences

- Shipwright proposes and makes its own fixes; a person sees an issue and a PR, not a log to read.
- At most 3 issues a day, and only while fewer than 3 are open; a cause whose issue is still open is not filed
  again. A cause that comes back after its issue closed is filed again, once per window.
- More PRs wait for a person: before this, only workflows and a few named files were high-risk; shell
  scripts, gates and the merge rule passed if every other check did.
- Runs that wait for a person write no outcome, so the retro does not see them; that wait is on purpose.
- Run text reaches a later agent as issue text, which the pipeline already treats as untrusted.
