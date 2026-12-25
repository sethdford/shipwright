#!/usr/bin/env bash
# unfinished-run.sh <issue-number> <hours> — prints when the issue's last pipeline run started, if
# that was more than <hours> ago and the run has not posted a result since; otherwise prints nothing.
# Ask pipeline-active.sh first: this does not look whether the run is still going.
#
# Every run that ends posts one comment with a `<!-- SHIPWRIGHT-RESULT: … -->` line: it completed,
# failed, or waits for a person (a pull request to merge, a budget to approve). The headline differs,
# so it is not read. Only comments of the bot count (bot-comments.sh, ADR-0007).
#
# Fails closed, printing nothing on stdout: exit 2 on bad input, otherwise 1 when the comments
# cannot be read.
set -euo pipefail

usage() { echo "unfinished-run.sh: $1" >&2; exit 2; }

issue="${1:-}"
hours="${2:-}"
[[ "$issue" =~ ^[1-9][0-9]*$ ]] || usage "usage: unfinished-run.sh <issue-number> <hours>"
[[ "$hours" =~ ^[1-9][0-9]{0,2}$ ]] || usage "hours must be a whole number from 1 to 999, got '$hours'"

CI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if ! comments=$("$CI_DIR/bot-comments.sh" "$issue"); then
    echo "unfinished-run.sh: cannot read bot comments for #${issue}" >&2
    exit 1
fi

jq -r --argjson hours "$hours" '
    def at: .createdAt | fromdateiso8601;
    ([.[] | select(.body | contains("Pipeline Starting"))] | max_by(at)) as $start
    | if $start == null or ($start | at) > now - $hours * 3600 then empty
      elif any(.[]; at >= ($start | at) and
        any(.body | split("\n")[]; test("^<!-- SHIPWRIGHT-RESULT: .* -->\r?$"))) then empty
      else $start.createdAt end' <<<"$comments"
