#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright pm test — Autonomous PM Agent test suite                     ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"
    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCK'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse) echo "/tmp/mock-repo" ;;
    log) echo "abc1234 fix: something" ;;
    diff) echo "" ;;
    *) echo "" ;;
esac
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/git"
    cat > "$TEST_TEMP_DIR/bin/gh" <<'MOCK'
#!/usr/bin/env bash
echo '[]'
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/gh"
    cat > "$TEST_TEMP_DIR/bin/claude" <<'MOCK'
#!/usr/bin/env bash
echo "Mock claude response"
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/claude"
    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

assert_pass() { local desc="$1"; TOTAL=$((TOTAL+1)); PASS=$((PASS+1)); echo -e "  ${GREEN}✓${RESET} ${desc}"; }
assert_fail() { local desc="$1" detail="${2:-}"; TOTAL=$((TOTAL+1)); FAIL=$((FAIL+1)); FAILURES+=("$desc"); echo -e "  ${RED}✗${RESET} ${desc}"; [[ -n "$detail" ]] && echo -e "    ${DIM}${detail}${RESET}"; }
echo ""
print_test_header "Shipwright PM Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""
setup_env

# ─── Test 1: help flag ────────────────────────────────────────────────────
echo -e "  ${CYAN}help command${RESET}"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" help 2>&1) && rc=0 || rc=$?
assert_eq "help exits 0" "0" "$rc"
assert_contains "help shows usage" "$output" "shipwright pm"
assert_contains "help shows subcommands" "$output" "SUBCOMMANDS"

# ─── Test 2: --help flag ──────────────────────────────────────────────────
output=$(bash "$SCRIPT_DIR/sw-pm.sh" --help 2>&1) && rc=0 || rc=$?
assert_eq "--help exits 0" "0" "$rc"

# ─── Test 3: analyze subcommand ───────────────────────────────────────────
echo ""
echo -e "  ${CYAN}analyze subcommand${RESET}"
if grep -q "exec bun" "$SCRIPT_DIR/sw-pm.sh" 2>/dev/null; then
    out_a=$(bash "$SCRIPT_DIR/sw-pm.sh" analyze 42 2>&1)
    if printf '%s' "$out_a" | jq -e '.issue == "42"' >/dev/null 2>&1; then assert_pass "analyze returns JSON with issue field"; else assert_fail "analyze returns JSON with issue field" "$out_a"; fi
    output=$(bash "$SCRIPT_DIR/sw-pm.sh" analyze 2>&1) && rc=0 || rc=$?
    assert_eq "analyze without issue exits 1" "1" "$rc"
    out_t=$(bash "$SCRIPT_DIR/sw-pm.sh" team 42 2>&1)
    if printf '%s' "$out_t" | jq -e '.roles | length > 0' >/dev/null 2>&1; then assert_pass "team returns JSON with roles"; else assert_fail "team returns JSON with roles" "$out_t"; fi
    out_o=$(bash "$SCRIPT_DIR/sw-pm.sh" orchestrate 42 2>&1)
    if printf '%s' "$out_o" | jq -e '.[0].name' >/dev/null 2>&1; then assert_pass "orchestrate returns JSON with stages"; else assert_fail "orchestrate returns JSON with stages" "$out_o"; fi
    out_r=$(bash "$SCRIPT_DIR/sw-pm.sh" recommend 42 2>&1)
    if printf '%s' "$out_r" | jq -e '.team.template and .stages[0]' >/dev/null 2>&1; then assert_pass "recommend produces valid team + stages"; else assert_fail "recommend produces valid team + stages" "$out_r"; fi
else
    (
        set +euo pipefail
        source "$SCRIPT_DIR/sw-pm.sh"
        result=$(analyze_issue 42 2>/dev/null)
        json_part=$(echo "$result" | sed -n '/^{/,/^}/p')
        if echo "$json_part" | jq -e '.issue' >/dev/null 2>&1 || echo "$result" | grep >/dev/null -F '"issue"'; then echo "ANALYZE_OK"; else echo "ANALYZE_FAIL"; fi
    ) > "$TEST_TEMP_DIR/analyze_out" 2>/dev/null
    if grep -q "ANALYZE_OK" "$TEST_TEMP_DIR/analyze_out"; then assert_pass "analyze_issue returns JSON with issue field"; else assert_fail "analyze_issue returns JSON with issue field"; fi
    output=$(bash "$SCRIPT_DIR/sw-pm.sh" analyze 2>&1) && rc=0 || rc=$?
    assert_eq "analyze without issue exits 1" "1" "$rc"
    (
        set +euo pipefail
        source "$SCRIPT_DIR/sw-pm.sh"
        mock_analysis='{"issue":"42","file_scope":"mock","complexity":5,"risk":"medium","estimated_effort_hours":8,"characteristics":{"is_security":false,"is_performance_critical":false}}'
        if recommend_team "$mock_analysis" 2>/dev/null | jq -e '.roles' >/dev/null 2>&1; then echo "TEAM_OK"; fi
        if orchestrate_stages "$mock_analysis" 2>/dev/null | jq -e '.[0].name' >/dev/null 2>&1; then echo "ORCH_OK"; fi
    ) > "$TEST_TEMP_DIR/team_out" 2>/dev/null
    if grep -q "TEAM_OK" "$TEST_TEMP_DIR/team_out"; then assert_pass "recommend_team returns JSON with roles"; else assert_fail "recommend_team returns JSON with roles"; fi
    if grep -q "ORCH_OK" "$TEST_TEMP_DIR/team_out"; then assert_pass "orchestrate_stages returns JSON with stages"; else assert_fail "orchestrate_stages returns JSON with stages"; fi
fi

# ─── Test 8: history / learn / error handling / state file ───────────────
echo ""
echo -e "  ${CYAN}history & learn subcommands${RESET}"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" history 2>&1) && rc=0 || rc=$?
assert_eq "history exits 0" "0" "$rc"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" history --json 2>&1) && rc=0 || rc=$?
assert_eq "history --json exits 0" "0" "$rc"
if printf '%s' "$output" | jq . >/dev/null 2>&1; then assert_pass "history --json outputs valid JSON"; else assert_fail "history --json outputs valid JSON"; fi
output=$(bash "$SCRIPT_DIR/sw-pm.sh" history --pattern 2>&1) && rc=0 || rc=$?
assert_eq "history --pattern exits 0" "0" "$rc"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" learn 42 success 2>&1) && rc=0 || rc=$?
assert_eq "learn exits 0" "0" "$rc"
assert_contains "learn confirms recording" "$output" "Recorded"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" learn 2>&1) && rc=0 || rc=$?
assert_eq "learn without args exits 1" "1" "$rc"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" learn 42 invalid 2>&1) && rc=0 || rc=$?
assert_eq "learn invalid outcome exits 1" "1" "$rc"
output=$(bash "$SCRIPT_DIR/sw-pm.sh" bogus 2>&1) && rc=0 || rc=$?
assert_eq "unknown command exits 1" "1" "$rc"
assert_contains "unknown command shows error" "$output" "Unknown command"
if [[ -f "$HOME/.shipwright/pm-history.json" ]]; then assert_pass "pm-history.json created"; else assert_fail "pm-history.json created"; fi

echo ""
echo ""
print_test_results
