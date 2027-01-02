# Safety runbook

Operating the Wave 1a safety controls: kill switch, breaker, budget, intake and the gated workflows.
Why they exist and how they compose: [ADR-0007](adr/0007-safety-controls.md). Dashboard and fleet
token setup: [dashboard-exposure.md](dashboard-exposure.md).

Every gate fails closed. If a source cannot be read (GitHub down, a bad token, a malformed cost file,
no Bun), nothing is dispatched, retried or filed. Fix the source; do not bypass the gate.

## Stop everything

| Scope | Stop | Lift |
|---|---|---|
| Every machine and CI | Add the `shipwright:pause` label to any open issue | Remove it from every open issue |
| This machine's daemon | `shipwright pause [reason]` (writes `~/.shipwright/daemon-pause.flag`) | `shipwright resume` |

Check: `shipwright paused` (exit 0 = paused, or unknown) for humans; scripts use
`shipwright paused --gate` (exit 0 = safe to dispatch). Create the label once if it is missing:
`gh label create shipwright:pause --color 000000 --description "Stops all Shipwright dispatch (ADR-0007)"`.

Labelling an issue `shipwright` runs `shipwright-label-dispatch.yml`. It skips held issues (below),
checks pause, breaker, budget, review WIP and the fix loop (retry count from the bot's `SHIPWRIGHT-RETRY`
markers), then applies the same first-dispatch rule as the scheduled dispatch. Only a `ready` issue
gets the dispatch marker and a pipeline. A closed gate, or an issue that is already running or
dispatched, ends that run with a notice, not a failure. An outage (a gate that cannot be verified)
fails the run. The pause label stops it too. Its runs are not in the breaker's history, so a refused
label never moves the breaker. Two labels on one issue run in order (a job-level concurrency group per
issue): the second is refused as already dispatched. Manual `workflow_dispatch` of
`shipwright-pipeline.yml` is an operator action and is **not** gated (see Re-run an issue manually).

## Read the gates

All read-only except `breaker check` and `gates check`, which open or update the
`shipwright:incident` issue when the breaker is open. Never run those two against the real repo
just to look.

- `shipwright breaker status [--json]`: `closed`, `open` (with when it opened and when the probe is
  allowed) or `half_open`. Opens at 5 failures in the last 8 finished pipeline runs; after 30 minutes
  the next run is the probe, and its result closes or re-opens it. A history with too few countable
  runs is reported as an error (indeterminate) and blocks.
- `shipwright budget status`: today's UTC spend against the cap. Set a cap with
  `shipwright cost budget set <usd>`. On GitHub the gate restores the shared run history
  first and counts every run that ended today; when that history can't be read, nothing is dispatched.
  A spent budget stops new runs until midnight UTC. A run that is already going may finish, within its
  own limit.
- `shipwright intake check --title "<title>" [--label <label>]`: whether automation may file an issue.
- `shipwright gates check --retry 0 --no-github`: the local view (pause flag, budget, fix loop); it
  skips the breaker, review WIP and the label. Refused on GitHub Actions.

To lift an open breaker, fix the cause (see the 2026-10-14 token failure in ADR-0007), then let one
run through: the first run created after the cool-down is the probe.

## Why an issue is not dispatched

- **Held labels.** Dispatch and auto-retry skip `auto-patrol`, `shipwright-stuck`,
  `shipwright-failed`, `shipwright-infra-issue` and `claimed:*`; the daemon skips `auto-patrol` and
  `shipwright-stuck`. A human opts an auto-filed issue in by removing `auto-patrol`.
  The workflows create the three `shipwright-*` labels when the repository lacks them. The sweep adds
  `shipwright-stuck` only when a run ended without any result; a run that waits for you is not stuck.
- **A split that stopped.** A big issue with `split:stuck` has a comment that names the piece it waits for
  (ADR-0064). Finish that piece, by a new run or by hand, and close it as completed: the split goes on by
  itself. When the $36 are spent, the bot starts no more pieces; a run that you start by hand is not
  held back. To give a split up, close the big issue and its open pieces.
- **Already handled.** `shipwright-dispatch.yml` and `shipwright-label-dispatch.yml` dispatch an issue
  once, through `scripts/ci/issue-dispatch-state.sh` (`ready`, `active` or `handled`). A relabel after a
  run is refused with a notice; to run it again, follow Re-run an issue manually. An issue with a bot
  comment containing `SHIPWRIGHT-DISPATCHED`, `SHIPWRIGHT-RETRY`, `Shipwright Pipeline` or
  `Pipeline Auth Failure` is never dispatched again automatically; retries belong to
  `shipwright-auto-retry.yml` (at most 3, from the highest bot `SHIPWRIGHT-RETRY` marker). It also sees runs
  that the queue started, retries each run once, and leaves a run that you cancelled alone (ADR-0062).
  A run that failed after it opened its pull request goes on where it stopped, with the same budget
  (ADR-0089). To do that by hand:
  `gh workflow run shipwright-pipeline.yml -f issue_number=<n> -f resume_run=<run id>`.
- **A fault in Shipwright itself.** The run retro files an issue labelled `retro` for it. When you merge its fix
  and the issue closes as completed, the issue that was stopped runs again by itself, once (ADR-0091). Close a
  `retro` issue as not planned when nothing should be fixed. It closes by itself when a run finds the fault
  already fixed (ADR-0094).
- **A retry that a gate refused.** The auto-retry run fails, and the watchdog runs it again every 15 to 45
  minutes for a day, until the gates allow it or nothing is left to retry (ADR-0094).
- **Daemon final failure.** A failed issue loses the watch label and gets `pipeline/failed`. If the
  watch label could not be removed, `.final_failed` in the daemon state holds it until a human
  removes the labels it was marked with.
- **A closed gate.** The dispatch and auto-retry logs show one line per gate; the daemon logs
  `Safety gates closed (rc=N)`.

## Say that a merge was bad

Put the label `merge:bad` on the merged pull request. The next count of the merge record, at the latest the next day, takes the right to merge
without a person away from that kind of change until five clean merges follow (ADR-0108). `merge:fine` overrides the
automatic sign. To count at once: `gh workflow run shipwright-record.yml`.

## Re-run an issue manually

1. Check the gates by hand: `shipwright paused` and `shipwright breaker status`. A manual run bypasses
   them.
2. Remove any held label you want to override.
3. `gh workflow run shipwright-pipeline.yml -f issue_number=N` (add `-f template=full` if needed).

Do not delete old pipeline or retry comments to make dispatch pick an issue up again: that also
resets its retry count. For a daemon host, re-add the watch label (`shipwright`) after removing the failure labels.

## Re-enable the workflows (maintainer only)

`shipwright-dispatch.yml`, `-watchdog.yml` and `-auto-retry.yml` are disabled since the 2026-10-13
loop, `shipwright-sweep.yml` since 2026-10-14. In order:

1. Rotate `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`) and confirm one manual pipeline run passes
   "Pre-flight auth check".
2. Merge the Wave 1a branch first. Until then keep `shipwright-sweep.yml` disabled: the old version
   re-dispatches failed issues. After the merge, confirm sweep and watchdog contain no
   `gh workflow run` outside comment text.
3. `shipwright breaker status`: closed, or open and cooling down after the failures.
4. Create the `shipwright:pause` label (above) so it is one click away.
5. Fleet hosts: set the same token on the dashboard and every worker, preferably as
   `SHIPWRIGHT_FLEET_TOKEN_FILE` (mode 600; workers warn otherwise), else `SHIPWRIGHT_FLEET_TOKEN`.
   Workers send it as `X-Shipwright-Token` on curl's stdin, never in argv; pipelines unset it so
   agents never see it. For CI's dashboard notifications, set the repository secrets
   `SHIPWRIGHT_FLEET_TOKEN` and `DASHBOARD_URL`. A claim the dashboard answers `401`/`403` fails
   (no GitHub-label fallback): check the token if the daemon logs "dashboard rejected the claim".
6. Clear `shipwright-stuck`, `shipwright-failed`, `shipwright-infra-issue` or stale `claimed:*`
   labels only on issues a human wants run again. Issues that already carry a dispatch, retry,
   pipeline or auth-failure comment are never dispatched again automatically; re-run them by hand
   (above).
7. Enable one at a time, checking each first scheduled run: `gh workflow enable` for
   `shipwright-watchdog.yml`, then `shipwright-sweep.yml`, `shipwright-auto-retry.yml`,
   `shipwright-dispatch.yml`.
8. In dispatch logs: the gate report (one JSON line per check, with each gate's verdict and any budget
   no-data warning), at most 3 dispatches, a `SHIPWRIGHT-DISPATCHED` comment before
   each, no read failures. In auto-retry logs: the backoff before the gates, and skips that name
   `held`, `active`, `abandoned`, `repeated`, `stopped`, `budget`, `exhausted` or `infra`.
9. Keep `shipwright:pause` ready. Labelling an issue `shipwright` passes the gates and the first-dispatch
   rule first (the label workflow above); a closed gate or a handled issue ends that run with a notice
   and nothing starts. Manual `workflow_dispatch` is an operator action and is not gated: check the gates
   by hand first.
