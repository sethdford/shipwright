#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  scripts/ci/unfinished-run.sh test — runs that never posted a result      ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Hermetic: gh is a mock that prints REST comment pages from $PAGES.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "CI: unfinished-run Tests"

setup_test_env "ci-unfinished-run"
trap 'cleanup_test_env; sw_test_teardown' EXIT
unset NO_GITHUB

export GITHUB_REPOSITORY="o/r"
export PAGES="$TEST_TEMP_DIR/pages.json"
mock_binary "gh" 'cat "$PAGES"'

UNFINISHED="$SCRIPT_DIR/ci/unfinished-run.sh"
START="⚓ **Shipwright Pipeline Starting**"
WAITS=$'⏸ **Waiting for a person** at stage `merge`.\n<!-- SHIPWRIGHT-RESULT: 0:merge:9 -->'
FAILED=$'❌ **Pipeline Failed** (exit code: 1)\n<!-- SHIPWRIGHT-RESULT: 1:build:9 -->'

# comments <hours ago|author|body>... — one REST page; author is "bot" (the workflow bot) or a login.
comments() {
    local a rest author
    for a in "$@"; do
        rest="${a#*|}"
        author="${rest%%|*}"
        jq -cn --argjson ago "${a%%|*}" --arg who "$author" --arg body "${rest#*|}" '
            {user: (if $who == "bot" then {login: "github-actions[bot]", type: "Bot"}
                    else {login: $who, type: "User"} end),
             created_at: (now - $ago * 3600 | floor | todateiso8601), body: $body}'
    done | jq -s . > "$PAGES"
}

found() { if [[ -n "$("$UNFINISHED" 7 4)" ]]; then echo unfinished; else echo none; fi; }

expect_exit() { # <desc> <code> <cmd...>
    local desc="$1" want="$2" rc=0
    shift 2
    "$@" >/dev/null 2>&1 || rc=$?
    assert_eq "$desc" "$want" "$rc"
}

print_test_section "which runs count"
comments
assert_eq "an issue that never ran" "none" "$(found)"
comments "5|bot|$START"
assert_eq "a run without a result" "unfinished" "$(found)"
assert_eq "it prints when the run started" "$(jq -r '.[0].created_at' "$PAGES")" "$("$UNFINISHED" 7 4)"
comments "3|bot|$START"
assert_eq "a run that is not old enough" "none" "$(found)"

print_test_section "every result ends a run"
comments "6|bot|$START" "5|bot|$WAITS"
assert_eq "a run that waits for a person" "none" "$(found)"
comments "6|bot|$START" "5|bot|$FAILED"
assert_eq "a run that failed" "none" "$(found)"
comments "9|bot|$START" "8|bot|$WAITS" "5|bot|$START"
assert_eq "an earlier run's result does not count for the last run" "unfinished" "$(found)"

print_test_section "only the bot's own result line counts"
comments "6|bot|$START" "5|somebody|$WAITS"
assert_eq "a result typed by a person" "unfinished" "$(found)"
comments "6|bot|$START" "5|bot|the log said <!-- SHIPWRIGHT-RESULT: 0:merge:9 --> here"
assert_eq "a result quoted in a line" "unfinished" "$(found)"

print_test_section "fails closed"
expect_exit "no issue number" 2 "$UNFINISHED" "" 4
expect_exit "hours that are no number" 2 "$UNFINISHED" 7 soon
echo "not json" > "$PAGES"
expect_exit "comments that cannot be read" 1 "$UNFINISHED" 7 4
assert_eq "and nothing on stdout" "" "$("$UNFINISHED" 7 4 2>/dev/null || true)"

print_test_results
