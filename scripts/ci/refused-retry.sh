#!/usr/bin/env bash
# refused-retry.sh — prints the auto-retry run that failed longest ago, so that the watchdog can run it
# again: a closed safety gate fails that run, and with it the only request for a retry (ADR-0094).
# Not one that ended less than 30 minutes ago, nor one from more than 26 hours ago (the daily budget
# has reset by then). Only reads.
set -euo pipefail

now="${NOW_EPOCH:-$(date +%s)}"
runs=$(gh api "repos/$GH_REPO/actions/workflows/shipwright-auto-retry.yml/runs?status=failure&per_page=100")
jq -r --argjson now "$now" '
    [.workflow_runs[]
     | select((.created_at | fromdateiso8601) > $now - 93600 and (.updated_at | fromdateiso8601) < $now - 1800)]
    | sort_by(.updated_at) | (.[0].id // empty)' <<<"$runs"
