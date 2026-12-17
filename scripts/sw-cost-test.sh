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

# ─── Test 2: initial show exits cleanly ──────────────────────────────────────
echo ""
echo -e "${DIM}  state management${RESET}"

show_empty=$(bash "$SCRIPT_DIR/sw-cost.sh" show 2>&1) && rc=0 || rc=$?
assert_eq "initial show exits 0" "0" "$rc"
assert_contains "initial show reports no entries" "$show_empty" "No cost entries"

# ─── Test 3: budget set & show commands ──────────────────────────────────────
echo ""
echo -e "${DIM}  budget commands${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" budget set 50.00 2>&1) && rc=0 || rc=$?
assert_eq "budget set exits 0" "0" "$rc"

budget_out=$(bash "$SCRIPT_DIR/sw-cost.sh" budget show 2>&1) && rc=0 || rc=$?
assert_eq "budget show exits 0" "0" "$rc"
assert_contains "budget show reflects configured limit" "$budget_out" "50"
assert_contains "budget show reports enabled" "$budget_out" "enabled"

# ─── Test 4: unknown command exits non-zero ──────────────────────────────────
echo ""
echo -e "${DIM}  error handling${RESET}"

output=$(bash "$SCRIPT_DIR/sw-cost.sh" nonexistent 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "Unknown command exits non-zero"
else
    assert_fail "Unknown command exits non-zero"
fi

# ─── Test 5: calculate command ───────────────────────────────────────────────
echo ""
echo -e "${DIM}  calculate${RESET}"

calc_out=$(bash "$SCRIPT_DIR/sw-cost.sh" calculate 50000 10000 opus 2>&1) && rc=0 || rc=$?
assert_eq "calculate exits 0" "0" "$rc"
assert_contains "calculate outputs USD figure" "$calc_out" "0.5000"

# ─── Test 6: context efficiency in cost dashboard ────────────────────────────
echo ""
echo -e "${DIM}  context efficiency in cost dashboard${RESET}"

mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
cat > "$TEST_TEMP_DIR/home/.shipwright/events.jsonl" <<'EVTEOF'
{"ts":"2026-02-27T10:00:00Z","type":"loop.context_efficiency","iteration":"1","raw_prompt_chars":"200000","trimmed_prompt_chars":"180000","trim_ratio":"10.0","budget_utilization":"100.0","budget_chars":"180000","job_id":"test-1"}
{"ts":"2026-02-27T10:01:00Z","type":"loop.context_efficiency","iteration":"2","raw_prompt_chars":"150000","trimmed_prompt_chars":"150000","trim_ratio":"0.0","budget_utilization":"83.3","budget_chars":"180000","job_id":"test-1"}
EVTEOF

_now_ep="$(date -u +%s)"
printf '{"entries":[{"ts":"2026-02-27T10:00:00Z","ts_epoch":%s,"input_tokens":50000,"output_tokens":10000,"cost_usd":1.50,"model":"opus","stage":"build","issue":"1"}],"summary":{}}\n' "$_now_ep" > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
cat > "$TEST_TEMP_DIR/home/.shipwright/budget.json" <<'BUDEOF'
{"daily_budget_usd":0,"enabled":false}
BUDEOF

dash_output=$(env HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" \
    bash "$SCRIPT_DIR/sw-cost.sh" show --period 30 2>&1) || true

assert_contains "Dashboard renders CONTEXT EFFICIENCY with event data" "$dash_output" "CONTEXT EFFICIENCY"
assert_contains "Dashboard shows avg budget utilization" "$dash_output" "Avg budget used"
assert_contains "Dashboard reports discarded chars" "$dash_output" "Chars discarded"

# ─── Test 7: check-budget fail-closed cap semantics ──────────────────────────
_cb() {
    sleep 0.02
    printf '%s\n' "$1" > "$TEST_TEMP_DIR/home/.shipwright/budget.json"
    env HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" \
        bash "$SCRIPT_DIR/sw-cost.sh" check-budget 1 >/dev/null 2>&1 && echo 0 || echo $?
}
assert_eq "check-budget: enabled cap 0.0 is unlimited" "0" "$(_cb '{"daily_budget_usd":0.0,"enabled":true}')"
assert_eq "check-budget: enabled cap \"0.00\" is unlimited" "0" "$(_cb '{"daily_budget_usd":"0.00","enabled":true}')"
assert_eq "check-budget: enabled cap that is not a number blocks" "2" "$(_cb '{"daily_budget_usd":null,"enabled":true}')"
assert_eq "check-budget: estimate over the cap blocks" "2" "$(_cb '{"daily_budget_usd":0.5,"enabled":true}')"
_today="$(date -u +%s)"
printf '{"entries":[{"ts_epoch":%s,"cost_usd":4}],"summary":{}}\n' "$_today" > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
assert_eq "check-budget: estimate landing exactly on the cap is allowed" "1" "$(_cb '{"daily_budget_usd":5,"enabled":true}')"
assert_eq "check-budget: spend already at the cap blocks" "2" "$(_cb '{"daily_budget_usd":4,"enabled":true}')"

# ─── Test 8: #8809 concurrent cost record preserves all 5 entries ────────────
print_test_section "cost record concurrent writes (#8809)"
_lock_home="$TEST_TEMP_DIR/home-concurrent"
mkdir -p "$_lock_home/.shipwright"
printf '{"entries":[],"summary":{}}\n' > "$_lock_home/.shipwright/costs.json"
_pids=()
for _i in 1 2 3 4 5; do
    env HOME="$_lock_home" bash "$SCRIPT_DIR/sw-cost.sh" record 1000 500 sonnet build "$_i" >/dev/null 2>&1 &
    _pids+=("$!")
done
_ok=0
for _p in "${_pids[@]}"; do
    wait "$_p" || _ok=1
done
assert_eq "parallel cost record exits 0" "0" "$_ok"
_recorded=$(env HOME="$_lock_home" bash "$SCRIPT_DIR/sw-cost.sh" show --json 2>/dev/null | jq '.entries // 0' 2>/dev/null || echo 0)
assert_eq "parallel cost record preserves all 5 entries" "5" "$_recorded"

# ═══════════════════════════════════════════════════════════════════════════════
# RESULTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo ""
print_test_results
