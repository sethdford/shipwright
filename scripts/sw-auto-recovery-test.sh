#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  sw-auto-recovery-test.sh — Auto Recovery System Test Suite (#8815)     ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-isolate.sh"
sw_test_isolate
PASS=0
FAIL=0

assert_equals() {
    local expected="$1" actual="$2" description="${3:-}"
    if [[ "$expected" == "$actual" ]]; then
        PASS=$((PASS + 1))
        echo -e "  \033[38;2;74;222;128m\033[1m✓\033[0m $description"
    else
        FAIL=$((FAIL + 1))
        echo -e "  \033[38;2;248;113;113m\033[1m✗\033[0m $description"
        echo "    Expected: $expected"
        echo "    Actual:   $actual"
    fi
}

assert_contains() {
    local needle="$1" haystack="$2" description="${3:-}"
    if echo "$haystack" | grep >/dev/null -F "$needle"; then
        PASS=$((PASS + 1))
        echo -e "  \033[38;2;74;222;128m\033[1m✓\033[0m $description"
    else
        FAIL=$((FAIL + 1))
        echo -e "  \033[38;2;248;113;113m\033[1m✗\033[0m $description"
        echo "    Expected to contain: $needle"
        echo "    Actual: $haystack"
    fi
}

assert_file_exists() {
    local path="$1" description="${2:-}"
    if [[ -f "$path" ]]; then
        PASS=$((PASS + 1))
        echo -e "  \033[38;2;74;222;128m\033[1m✓\033[0m $description"
    else
        FAIL=$((FAIL + 1))
        echo -e "  \033[38;2;248;113;113m\033[1m✗\033[0m $description"
        echo "    File not found: $path"
    fi
}

TMPDIR_TEST=$(mktemp -d 2>/dev/null || echo "${TMPDIR:-/tmp}/auto-recovery-test-$$")
mkdir -p "$TMPDIR_TEST" 2>/dev/null || true
trap 'rm -rf "$TMPDIR_TEST"; sw_test_teardown' EXIT

export RECOVERY_STATE_FILE="$TMPDIR_TEST/recovery-state.json"
export RECOVERY_PATTERNS_FILE="$TMPDIR_TEST/recovery-patterns.json"
export RECOVERY_LOG_FILE="$TMPDIR_TEST/recovery-log.jsonl"
export RECOVERY_MAX_ATTEMPTS=4
unset ARTIFACTS_DIR

source "$SCRIPT_DIR/lib/auto-recovery.sh"

test_classify_auth() {
    local result
    result=$(recovery_classify_error "Invalid API key · Please run /login")
    assert_equals "auth" "$result" "delegates auth error to TS classifier"
}

test_classify_environment() {
    local result
    result=$(recovery_classify_error "bun: command not found")
    assert_equals "environment" "$result" "delegates environment error to TS classifier"
}

test_classify_transient() {
    local result
    result=$(recovery_classify_error "API Error: 503 Service Unavailable")
    assert_equals "transient" "$result" "delegates transient error to TS classifier"
}

test_classify_invalid_input() {
    local result
    result=$(recovery_classify_error "GraphQL: Could not resolve to an Issue with the number 999.")
    assert_equals "invalid_input" "$result" "delegates invalid_input to TS classifier"
}

test_classify_run_record() {
    local art="$TMPDIR_TEST/art"
    mkdir -p "$art"
    echo '{"class":"max_turns","fingerprint":"max_turns:1234","action":"retry","reason":"cap"}' > "$art/failure-classification.json"
    local result
    result=$(ARTIFACTS_DIR="$art" SW_BUN=/nonexistent/bun recovery_classify_error "ignored text")
    assert_equals "max_turns" "$result" "reads single failure-classification.json run record without re-spawning bun"
}

test_classify_empty() {
    local result
    result=$(recovery_classify_error "")
    assert_equals "unknown" "$result" "empty input classified as unknown"
}

test_classify_unknown() {
    local result
    result=$(recovery_classify_error "AssertionError: Expected 5 to equal 10")
    assert_equals "unknown" "$result" "generic assertion error classified as unknown"
}

test_get_strategy_auth() {
    local result
    result=$(recovery_get_strategy "auth")
    assert_contains "flag_human" "$result" "auth gets flag_human strategy"
}

test_get_strategy_environment() {
    local result
    result=$(recovery_get_strategy "environment")
    assert_contains "retry_with_cleanup" "$result" "environment gets retry_with_cleanup strategy"
}

test_get_strategy_max_turns() {
    local result
    result=$(recovery_get_strategy "max_turns")
    assert_contains "escalate_model" "$result" "max_turns gets escalate_model strategy"
}

test_attempt_succeeds() {
    rm -f "$RECOVERY_STATE_FILE"
    local result=0
    recovery_attempt "SyntaxError: Unexpected token" "$TMPDIR_TEST" "" >/dev/null 2>&1 || result=$?
    assert_equals "0" "$result" "recovery_attempt succeeds on retryable error"
    assert_file_exists "$RECOVERY_STATE_FILE" "recovery creates state file"
}

test_attempt_auth_flags_human() {
    rm -f "$RECOVERY_STATE_FILE"
    local result=0
    recovery_attempt "Invalid API key · Please run /login" "$TMPDIR_TEST" "" >/dev/null 2>&1 || result=$?
    assert_equals "1" "$result" "recovery_attempt flags human (no retry) on auth error"
}

test_attempt_exhaustion() {
    mkdir -p "$(dirname "$RECOVERY_STATE_FILE")"
    echo '{"attempts":4,"history":[],"current_model":"","escalation_level":0}' > "$RECOVERY_STATE_FILE"
    local result=0
    recovery_attempt "some error" "$TMPDIR_TEST" "" >/dev/null 2>&1 || result=$?
    assert_equals "1" "$result" "recovery fails when attempts exhausted"
}

test_reset() {
    mkdir -p "$(dirname "$RECOVERY_STATE_FILE")"
    echo '{"attempts":3,"history":[{"attempt":1}],"current_model":"sonnet","escalation_level":1}' > "$RECOVERY_STATE_FILE"
    recovery_reset >/dev/null 2>&1
    local attempts
    attempts=$(jq -r '.attempts' "$RECOVERY_STATE_FILE" 2>/dev/null || echo "FAIL")
    assert_equals "0" "$attempts" "reset clears attempt counter to 0"
}

test_before_circuit_breaker() {
    rm -f "$RECOVERY_STATE_FILE"
    local error_log="$TMPDIR_TEST/error-log.jsonl"
    echo '{"error":"TypeError: Cannot read property of null"}' > "$error_log"
    local result=0
    recovery_before_circuit_breaker "$error_log" "$TMPDIR_TEST" "" >/dev/null 2>&1 || result=$?
    assert_equals "0" "$result" "before_circuit_breaker recovers from error log"
}

test_before_circuit_breaker_no_error() {
    local result=0
    recovery_before_circuit_breaker "" "$TMPDIR_TEST" "" >/dev/null 2>&1 || result=$?
    assert_equals "1" "$result" "before_circuit_breaker fails with no error context"
}

test_module_guard() {
    assert_equals "1" "$_AUTO_RECOVERY_LOADED" "module guard variable is set"
}

echo "sw-auto-recovery-test.sh"
test_classify_auth
test_classify_environment
test_classify_transient
test_classify_invalid_input
test_classify_run_record
test_classify_empty
test_classify_unknown
test_get_strategy_auth
test_get_strategy_environment
test_get_strategy_max_turns
test_attempt_succeeds
test_attempt_auth_flags_human
test_attempt_exhaustion
test_reset
test_before_circuit_breaker
test_before_circuit_breaker_no_error
test_module_guard

echo ""
echo "PASS: $PASS"
echo "FAIL: $FAIL"
TOTAL=$((PASS + FAIL))
if [[ "$FAIL" -eq 0 ]]; then
    echo "  All $TOTAL tests passed"
    exit 0
else
    echo "  $FAIL of $TOTAL tests failed"
    exit 1
fi
