#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright lib/safety-gates test — bash callers of the TS safety gates  ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Hermetic: bun and gh are mocks; no tmux, no network, temp HOME.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Lib: safety-gates Tests"

setup_test_env "lib-safety-gates"
trap 'cleanup_test_env; sw_test_teardown' EXIT

export BUN_LOG="$TEST_TEMP_DIR/bun.log"
export GH_LOG="$TEST_TEMP_DIR/gh.log"
export BUN_EXIT=0
# Each argument on its own line, so tests can check argv boundaries exactly.
mock_binary "bun" 'printf "%s\n" "$@" >> "$BUN_LOG"; printf -- "--\n" >> "$BUN_LOG"; exit "$BUN_EXIT"'
mock_binary "gh" 'printf "%s\n" "$@" >> "$GH_LOG"'

source "$SCRIPT_DIR/lib/safety-gates.sh"

# bun_call — the arguments after the CLI path, space-joined (one call logged).
bun_call() {
    sed -n '2,$p' "$BUN_LOG" | sed '/^--$/,$d' | tr '\n' ' ' | sed 's/ $//'
}

# ─── dispatch eligibility ─────────────────────────────────────────────────
print_test_section "dispatch eligibility (auto-filed and stuck issues are skipped)"

issues='[{"number":1,"labels":[{"name":"shipwright"}]},
 {"number":2,"labels":[{"name":"auto-patrol"},{"name":"shipwright"}]},
 {"number":3,"labels":[]},
 {"number":4,"labels":[{"name":"shipwright-stuck"}]},
 {"number":5,"labels":[{"name":"Auto-Patrol"}]},
 {"number":6,"labels":[{"name":"shipwright-failed"}]},
 {"number":7,"labels":[{"name":"Shipwright-Infra-Issue"},{"name":"shipwright"}]},
 {"number":8,"labels":[{"name":"shipwright-failed-meta"}]},
 {"number":9,"labels":[{"name":"claimed:host-a"},{"name":"shipwright"}]},
 {"number":10,"labels":[{"name":"Claimed:Host-B"}]},
 {"number":11,"labels":[{"name":"unclaimed:x"}]}]'
assert_eq "filters gh issue list JSON (auto-patrol, stuck, failed, infra-issue, claimed:*)" "1 3 8 11" \
    "$(dispatchable_issue_numbers <<<"$issues" | tr '\n' ' ' | sed 's/ $//')"
assert_eq "honors a configured PATROL_LABEL in the issue list" "1 2 3 5 8 11" \
    "$(PATROL_LABEL="patrol" dispatchable_issue_numbers <<<"$issues" | tr '\n' ' ' | sed 's/ $//')"
if dispatchable_issue_numbers <<<'{"number":1}' >/dev/null 2>&1; then
    assert_fail "a non-array issue list fails"
else
    assert_pass "a non-array issue list fails"
fi
if dispatchable_issue_numbers <<<"not json" >/dev/null 2>&1; then
    assert_fail "malformed issue JSON fails"
else
    assert_pass "malformed issue JSON fails"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# #8802: Daemon / CI hold-label parity
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "dispatch_hold_labels parity (#8802)"

_holds=$(dispatch_hold_labels)
for _h in auto-patrol shipwright-stuck shipwright-failed shipwright-infra-issue; do
    assert_contains "shared hold list contains ${_h}" "$_holds" "$_h"
done

_issues_fixture='[
  {"number": 10, "labels": [{"name": "shipwright"}]},
  {"number": 11, "labels": [{"name": "shipwright"}, {"name": "shipwright-failed"}]},
  {"number": 12, "labels": [{"name": "shipwright"}, {"name": "shipwright-infra-issue"}]},
  {"number": 13, "labels": [{"name": "shipwright"}, {"name": "claimed:other"}]},
  {"number": 14, "labels": [{"name": "shipwright"}, {"name": "bug"}]}
]'
_picked=$(printf '%s' "$_issues_fixture" | dispatchable_issue_numbers | tr '\n' ' ' | sed 's/ *$//')
assert_eq "dispatchable_issue_numbers drops the held and claimed issues" "10 14" "$_picked"

print_test_results
