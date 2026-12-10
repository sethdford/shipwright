#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright vitals test — Validate pipeline health scoring               ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright/progress"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright/optimization"
    mkdir -p "$TEST_TEMP_DIR/artifacts"
    mkdir -p "$TEST_TEMP_DIR/bin"

    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi

    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "diff" ]]; then
    echo " 2 files changed, 150 insertions(+)"
else
    echo "mock git"
fi
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    echo '{"entries":[],"summary":{}}' > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
    echo '{"daily_budget_usd":0,"enabled":false}' > "$TEST_TEMP_DIR/home/.shipwright/budget.json"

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

echo ""
print_test_header "Shipwright Pipeline Vitals Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""

setup_env

echo -e "${DIM}  help / errors${RESET}"
output=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --help 2>&1) && rc=0 || rc=$?
assert_eq "--help exits 0" "0" "$rc"
assert_contains "--help shows USAGE" "$output" "USAGE"
assert_contains "--help shows OPTIONS" "$output" "OPTIONS"
assert_contains "--help mentions --json" "$output" "--json"
assert_contains "--help mentions --score" "$output" "--score"
assert_contains "--help mentions --verdict" "$output" "--verdict"
assert_contains "--help mentions --budget" "$output" "--budget"

bad_rc=0
bad_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --badopt 2>&1) || bad_rc=$?
assert_eq "unknown option exits non-zero" "1" "$bad_rc"
assert_contains "unknown option prints error" "$bad_out" "Unknown option"

echo ""
echo -e "${DIM}  json / score / verdict / budget / dashboard${RESET}"
json_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --json 2>&1) && rc=0 || rc=$?
assert_eq "--json exits 0" "0" "$rc"
if printf '%s\n' "$json_out" | jq . >/dev/null 2>&1; then
    assert_pass "--json outputs valid JSON"
else
    assert_fail "--json outputs valid JSON" "output: $json_out"
fi
for field in health_score verdict recommended_action signals pipeline budget errors ts; do
    if printf '%s\n' "$json_out" | jq -e "has(\"$field\")" >/dev/null 2>&1; then
        assert_pass "--json contains $field"
    else
        assert_fail "--json contains $field"
    fi
done

score_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --score 2>&1) && rc=0 || rc=$?
score_val=$(printf '%s\n' "$score_out" | grep -oE '^[0-9]+$' | head -1)
if [[ -n "$score_val" && "$score_val" -ge 0 && "$score_val" -le 100 ]]; then
    assert_pass "--score outputs valid number (${score_val})"
else
    assert_fail "--score outputs valid number" "output: $score_out"
fi

verdict_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --verdict 2>&1) && rc=0 || rc=$?
assert_eq "--verdict exits 0" "0" "$rc"
if [[ "$verdict_out" == "continue" || "$verdict_out" == "warn" || "$verdict_out" == "intervene" || "$verdict_out" == "abort" ]]; then
    assert_pass "--verdict returns valid verdict: $verdict_out"
else
    assert_fail "--verdict returns valid verdict" "got: $verdict_out"
fi

budget_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --budget 2>&1) && rc=0 || rc=$?
assert_eq "--budget exits 0" "0" "$rc"
assert_eq "--budget returns ok when disabled" "ok" "$budget_out"

dash_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" 2>&1) && rc=0 || rc=$?
assert_eq "dashboard exits 0" "0" "$rc"
assert_contains "dashboard shows Pipeline Vitals" "$dash_out" "Pipeline Vitals"
assert_contains "dashboard shows Health Score" "$dash_out" "Health Score:"
assert_contains "dashboard shows Recommendation" "$dash_out" "Recommendation:"

echo ""
echo -e "${DIM}  progress, state, and budget fixtures${RESET}"
state_file="$TEST_TEMP_DIR/pipeline-state.md"
cat > "$state_file" <<'STATEEOF'
current_stage: build
stage_progress: iteration 3
elapsed: 5m
issue: "1"
STATEEOF

progress_file="$TEST_TEMP_DIR/home/.shipwright/progress/issue-1.json"
cat > "$progress_file" <<'PROGEOF'
{
  "snapshots": [
    {"stage": "intake", "iteration": 0, "diff_lines": 0, "ts": "2024-01-01T00:00:00Z"},
    {"stage": "build", "iteration": 1, "diff_lines": 50, "ts": "2024-01-01T00:01:00Z"},
    {"stage": "build", "iteration": 2, "diff_lines": 120, "ts": "2024-01-01T00:02:00Z"}
  ],
  "no_progress_count": 0
}
PROGEOF

fixture_json=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --state "$state_file" --artifacts "$TEST_TEMP_DIR/artifacts" --issue 1 --json 2>&1) && rc=0 || rc=$?
assert_eq "fixture --json exits 0" "0" "$rc"
assert_eq "fixture detects build stage" "build" "$(printf '%s\n' "$fixture_json" | jq -r .pipeline.stage)"
assert_eq "fixture detects iteration 3" "3" "$(printf '%s\n' "$fixture_json" | jq -r .pipeline.iteration)"
assert_eq "fixture momentum is 60" "60" "$(printf '%s\n' "$fixture_json" | jq -r .signals.momentum)"
assert_eq "fixture convergence is 100" "100" "$(printf '%s\n' "$fixture_json" | jq -r .signals.convergence)"
persisted=$(jq -r '.last_health_score // ""' "$progress_file")
if [[ -n "$persisted" && "$persisted" =~ ^[0-9]+$ ]]; then
    assert_pass "persists last_health_score ($persisted)"
else
    assert_fail "persists last_health_score" "got: $persisted"
fi

now_epoch=$(date +%s)
echo '{"daily_budget_usd":1,"enabled":true}' > "$TEST_TEMP_DIR/home/.shipwright/budget.json"
printf '{"entries":[{"ts_epoch":%s,"cost_usd":0.95}],"summary":{}}\n' "$now_epoch" > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
stop_out=$(bash "$SCRIPT_DIR/sw-pipeline-vitals.sh" --state "$state_file" --budget 2>&1)
assert_eq "exhausted budget trajectory returns stop" "stop" "$stop_out"

echo ""
echo ""
print_test_results
