#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright cost test — Validate token usage & cost intelligence         ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"

    # Link real jq
    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi

    # Mock git
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
echo "mock git"
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Mock sqlite3
    cat > "$TEST_TEMP_DIR/bin/sqlite3" <<'MOCKEOF'
#!/usr/bin/env bash
echo ""
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/sqlite3"

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

assert_pass() {
    local desc="$1"
    echo -e "  ${GREEN}✓${RESET} ${desc}"
}

assert_fail() {
    local desc="$1"
    local detail="${2:-}"
    FAILURES+=("$desc")
    echo -e "  ${RED}✗${RESET} ${desc}"
    [[ -n "$detail" ]] && echo -e "    ${DIM}${detail}${RESET}"
}

# ═══════════════════════════════════════════════════════════════════════════════
# TESTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
print_test_header "Shipwright Cost Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""

setup_env

# ─── Test 1: help command ────────────────────────────────────────────────────
echo -e "${DIM}  help / version${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" help 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "help exits 0"
else
    assert_fail "help exits 0" "exit code: $rc"
fi
assert_contains "help shows USAGE" "$output" "USAGE"
assert_contains "help shows COMMANDS" "$output" "COMMANDS"
assert_contains "help mentions show" "$output" "show"
assert_contains "help mentions budget" "$output" "budget"
assert_contains "help mentions calculate" "$output" "calculate"

# ─── Test 2: VERSION is defined ─────────────────────────────────────────────
version_line=$(grep '^VERSION=' "$SCRIPT_DIR/sw-cost.sh" | head -1)
if [[ -n "$version_line" ]]; then
    assert_pass "VERSION variable defined"
else
    assert_fail "VERSION variable defined"
fi

# ─── Test 3: cost dir creation ──────────────────────────────────────────────
echo ""
echo -e "${DIM}  state management${RESET}"

# Running 'show' should create cost files
bash "$SCRIPT_DIR/sw-cost.sh" show >/dev/null 2>&1 || true
if [[ -f "$HOME/.shipwright/costs.json" ]]; then
    assert_pass "costs.json created on first use"
else
    assert_fail "costs.json created on first use"
fi
if [[ -f "$HOME/.shipwright/budget.json" ]]; then
    assert_pass "budget.json created on first use"
else
    assert_fail "budget.json created on first use"
fi

# ─── Test 4: costs.json has valid structure ─────────────────────────────────
cost_valid=$(jq -e '.entries' "$HOME/.shipwright/costs.json" >/dev/null 2>&1&& echo "yes" || echo "no")
assert_eq "costs.json has entries array" "yes" "$cost_valid"

# ─── Test 5: budget.json has valid structure ────────────────────────────────
budget_valid=$(jq -e '.daily_budget_usd' "$HOME/.shipwright/budget.json" >/dev/null 2>&1 && echo "yes" || echo "no")
assert_eq "budget.json has daily_budget_usd" "yes" "$budget_valid"

# ─── Test 6: budget set command ─────────────────────────────────────────────
echo ""
echo -e "${DIM}  budget commands${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" budget set 50.00 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "budget set exits 0"
else
    assert_fail "budget set exits 0" "exit code: $rc"
fi

# Verify budget was written
budget_val=$(jq -r '.daily_budget_usd' "$HOME/.shipwright/budget.json" 2>/dev/null || echo "")
assert_eq "budget set to 50" "50.00" "$budget_val"

# ─── Test 7: budget show command ────────────────────────────────────────────
output=$(bash "$SCRIPT_DIR/sw-cost.sh" budget show 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "budget show exits 0"
else
    assert_fail "budget show exits 0" "exit code: $rc"
fi

# ─── Test 8: unknown command exits non-zero ─────────────────────────────────
echo ""
echo -e "${DIM}  error handling${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" nonexistent 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "Unknown command exits non-zero"
else
    assert_fail "Unknown command exits non-zero"
fi

# ─── Test 9: calculate command ──────────────────────────────────────────────
echo ""
echo -e "${DIM}  calculate${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" calculate 50000 10000 opus 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "calculate exits 0"
else
    assert_fail "calculate exits 0" "exit code: $rc"
fi

# ─── Test 10: set -euo pipefail ─────────────────────────────────────────────
echo ""
echo -e "${DIM}  script safety${RESET}"

if grep -q '^set -euo pipefail' "$SCRIPT_DIR/sw-cost.sh"; then
    assert_pass "Uses set -euo pipefail"
else
    assert_fail "Uses set -euo pipefail"
fi

if grep -q "trap.*ERR" "$SCRIPT_DIR/sw-cost.sh"; then
    assert_pass "ERR trap is set"
else
    assert_fail "ERR trap is set"
fi

# ─── Test: context efficiency section in dashboard ─────────────────────────
echo ""
echo -e "${DIM}  context efficiency in cost dashboard${RESET}"

if grep -q 'CONTEXT EFFICIENCY' "$SCRIPT_DIR/sw-cost.sh"; then
    assert_pass "Cost dashboard has CONTEXT EFFICIENCY section"
else
    assert_fail "Cost dashboard has CONTEXT EFFICIENCY section"
fi

if grep -q 'loop.context_efficiency' "$SCRIPT_DIR/sw-cost.sh"; then
    assert_pass "Cost dashboard reads loop.context_efficiency events"
else
    assert_fail "Cost dashboard reads loop.context_efficiency events"
fi

if grep -q 'Avg budget used' "$SCRIPT_DIR/sw-cost.sh" && grep -q 'Chars discarded' "$SCRIPT_DIR/sw-cost.sh"; then
    assert_pass "Context efficiency reports utilization and waste"
else
    assert_fail "Context efficiency reports utilization and waste"
fi

# Functional test: write mock events and verify dashboard parses them
mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
cat > "$TEST_TEMP_DIR/home/.shipwright/events.jsonl" <<'EVTEOF'
{"ts":"2026-02-27T10:00:00Z","type":"loop.context_efficiency","iteration":"1","raw_prompt_chars":"200000","trimmed_prompt_chars":"180000","trim_ratio":"10.0","budget_utilization":"100.0","budget_chars":"180000","job_id":"test-1"}
{"ts":"2026-02-27T10:01:00Z","type":"loop.context_efficiency","iteration":"2","raw_prompt_chars":"150000","trimmed_prompt_chars":"150000","trim_ratio":"0.0","budget_utilization":"83.3","budget_chars":"180000","job_id":"test-1"}
EVTEOF

# Also need cost data for the dashboard to run
cat > "$TEST_TEMP_DIR/home/.shipwright/costs.json" <<'COSTEOF'
{"entries":[{"ts":"2026-02-27T10:00:00Z","ts_epoch":1772125200,"input_tokens":50000,"output_tokens":10000,"cost_usd":1.50,"model":"opus","stage":"build","issue":"1"}],"summary":{}}
COSTEOF
cat > "$TEST_TEMP_DIR/home/.shipwright/budget.json" <<'BUDEOF'
{"daily_budget_usd":0,"enabled":false}
BUDEOF

dash_output=$(env HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" \
    bash "$SCRIPT_DIR/sw-cost.sh" show --period 30 2>&1) || true

if echo "$dash_output" | grep >/dev/null "CONTEXT EFFICIENCY"; then
    assert_pass "Dashboard renders CONTEXT EFFICIENCY with event data"
else
    assert_fail "Dashboard renders CONTEXT EFFICIENCY with event data" "output: $(echo "$dash_output" | tail -5)"
fi

if echo "$dash_output" | grep >/dev/null "Avg budget used"; then
    assert_pass "Dashboard shows avg budget utilization"
else
    assert_fail "Dashboard shows avg budget utilization"
fi

# ─── check-budget: a zero cap is unlimited however it is spelled; a non-number blocks ───
_cb() {
    printf '%s\n' "$1" > "$TEST_TEMP_DIR/home/.shipwright/budget.json"
    env HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" \
        bash "$SCRIPT_DIR/sw-cost.sh" check-budget 1 >/dev/null 2>&1 && echo 0 || echo $?
}
# SQLite reads `budget set 0` back as 0.0; that used to be enforced as a $0 cap.
assert_eq "check-budget: enabled cap 0.0 is unlimited" "0" "$(_cb '{"daily_budget_usd":0.0,"enabled":true}')"
assert_eq "check-budget: enabled cap \"0.00\" is unlimited" "0" "$(_cb '{"daily_budget_usd":"0.00","enabled":true}')"
assert_eq "check-budget: enabled cap that is not a number blocks" "2" "$(_cb '{"daily_budget_usd":null,"enabled":true}')"
assert_eq "check-budget: estimate over the cap blocks" "2" "$(_cb '{"daily_budget_usd":0.5,"enabled":true}')"
# Cap rule shared with the TS gate: an estimate landing exactly on the cap is allowed; spend at the cap blocks.
_today="$(date -u +%s)"
printf '{"entries":[{"ts_epoch":%s,"cost_usd":4}],"summary":{}}\n' "$_today" > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
assert_eq "check-budget: estimate landing exactly on the cap is allowed" "1" "$(_cb '{"daily_budget_usd":5,"enabled":true}')"
assert_eq "check-budget: spend already at the cap blocks" "2" "$(_cb '{"daily_budget_usd":4,"enabled":true}')"

# ─── #8809: cost record locks cleanly when flock is unavailable ───
print_test_section "cost record portable lock fallback (#8809)"
_no_flock_dir="$TEST_TEMP_DIR/no-flock-bin"
mkdir -p "$_no_flock_dir"
for _cmd in bash sh jq awk sed grep cat mv rm mkdir rmdir date mktemp ps sleep touch tr wc cut head tail uname env sqlite3; do
    _p=$(command -v "$_cmd" 2>/dev/null || true)
    [[ -n "$_p" ]] && ln -sf "$_p" "$_no_flock_dir/$_cmd"
done
_lock_home="$TEST_TEMP_DIR/home-no-flock"
mkdir -p "$_lock_home/.shipwright"
printf '{"entries":[],"summary":{}}\n' > "$_lock_home/.shipwright/costs.json"
_pids=()
for _i in 1 2 3 4 5; do
    env HOME="$_lock_home" PATH="$_no_flock_dir"         bash "$SCRIPT_DIR/sw-cost.sh" record 1000 500 sonnet build "$_i" >/dev/null 2>&1 &
    _pids+=("$!")
done
_ok=0
for _p in "${_pids[@]}"; do
    wait "$_p" || _ok=1
done
assert_eq "parallel cost record without flock exits 0" "0" "$_ok"
_recorded=$(jq '.entries | length' "$_lock_home/.shipwright/costs.json" 2>/dev/null || echo 0)
assert_eq "parallel cost record without flock preserves all 5 entries" "5" "$_recorded"

# ═══════════════════════════════════════════════════════════════════════════════
# RESULTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo ""
print_test_results
