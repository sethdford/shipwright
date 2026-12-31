#!/usr/bin/env bash
# run-outcome.sh <events.jsonl> — adds how this GitHub run ended to the shared event log.
#
# The pipeline writes the event itself (.claude/pipeline-artifacts/run-outcome.json). A run that was
# cancelled or timed out could not: it gets a `pipeline.stopped` event from what its state file says, so
# that `predict` and `vitals` learn from it too (ADR-0100). A run that waits for a person gets none.
#
# ISSUE_SIZE is what the triage said about the issue: fast, standard or full.
#
# Env: GITHUB_RUN_ID, GITHUB_SHA, GITHUB_REPOSITORY, ISSUE_NUMBER, ISSUE_SIZE.
set -euo pipefail

LOG="${1:?usage: run-outcome.sh <events.jsonl>}"
OUTCOME=".claude/pipeline-artifacts/run-outcome.json"
STATE=".claude/pipeline-state.md"

case "${ISSUE_SIZE:-}" in
    fast|standard|full) SIZE="$ISSUE_SIZE" ;;
    *) SIZE="" ;;
esac

mkdir -p "$(dirname "$LOG")"

if [[ -f "$OUTCOME" ]]; then
    if ! LINE=$(jq -ce --arg gh_run "${GITHUB_RUN_ID:-}" --arg main_sha "${GITHUB_SHA:-}" \
        --arg size "$SIZE" \
        '. + {gh_run_id: $gh_run, main_sha: $main_sha} + (if $size == "" then {} else {size: $size} end)' "$OUTCOME"); then
        echo "::warning::the run outcome could not be read; later runs will not learn from this run"
        exit 0
    fi
    printf '%s\n' "$LINE" >> "$LOG"
    exit 0
fi

if [[ ! -f "$STATE" ]]; then
    echo "The pipeline did not start, so there is nothing to record"
    exit 0
fi

field() { sed -n "s/^$1: *//p" "$STATE" | head -1 | tr -d '"'; }

STATUS=$(field status)
if [[ "$STATUS" == "waiting_approval" || "$STATUS" == "complete" || "$STATUS" == "idle" ]]; then
    echo "The run is ${STATUS}, so it was not stopped"
    exit 0
fi

# started_at and updated_at have milliseconds, which jq's fromdateiso8601 refuses. The state file is
# written when a stage begins, so the last stage has run since updated_at.
LINE=$(jq -cn \
    --arg run "$(field run_id)" --arg stage "$(field current_stage)" --arg template "$(field pipeline)" \
    --arg started "$(field started_at)" --arg updated "$(field updated_at)" \
    --arg issue "${ISSUE_NUMBER:-}" --arg repo "${GITHUB_REPOSITORY:-}" \
    --arg gh_run "${GITHUB_RUN_ID:-}" --arg main_sha "${GITHUB_SHA:-}" --arg size "$SIZE" '
    def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
    (now | floor) as $now
    | {ts: ($now | todateiso8601), ts_epoch: $now, type: "pipeline.stopped", run_id: $run,
       failed_stage: $stage, reason: "cancelled or timed out", template: $template, repo: ($repo | ascii_downcase),
       duration_s: ($now - ($started | epoch)),
       timeline: [{stage: $stage, ok: false, seconds: ($now - ($updated | epoch))}],
       gh_run_id: $gh_run, main_sha: $main_sha}
    + (if $issue | test("^[0-9]+$") then {issue: ($issue | tonumber)} else {} end)
    + (if $size == "" then {} else {size: $size} end)') || {
    echo "::warning::the state file could not be read; later runs will not learn from this run"
    exit 0
}
printf '%s\n' "$LINE" >> "$LOG"
echo "Recorded a run that was stopped at stage $(field current_stage)"
