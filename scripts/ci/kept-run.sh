#!/usr/bin/env bash
# kept-run.sh <run-id> <issue> — prints the run id when that failed pipeline run kept itself on this
# branch, so that a new one can go on with it (ADR-0089), and nothing when it did not. Only reads.
set -euo pipefail

run="${1:-}" issue="${2:-}"
[[ "$run" =~ ^[1-9][0-9]*$ && "$issue" =~ ^[1-9][0-9]*$ ]] || { echo "usage: kept-run.sh <run-id> <issue>" >&2; exit 2; }
kept=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?name=waiting-run-$issue")
count=$(jq --arg ref "$GITHUB_REF_NAME" \
    '[.artifacts[] | select((.expired | not) and .workflow_run.head_branch == $ref)] | length' <<<"$kept")
if [[ "$count" -gt 0 ]]; then printf '%s\n' "$run"; fi
