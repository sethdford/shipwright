#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright self-optimize test — CLI parity suite for learning & tuning  ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright/optimization"
    export HOME="$TEST_TEMP_DIR/home"
    export EVENTS_FILE="$TEST_TEMP_DIR/home/.shipwright/events.jsonl"
    export OPTIMIZATION_DIR="$TEST_TEMP_DIR/home/.shipwright/optimization"
    export OUTCOMES_FILE="$OPTIMIZATION_DIR/outcomes.jsonl"
    export TEMPLATE_WEIGHTS_FILE="$OPTIMIZATION_DIR/template-weights.json"
    export ITERATION_MODEL_FILE="$OPTIMIZATION_DIR/iteration-model.json"
    export NO_GITHUB=true
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

assert_pass() { local desc="$1"; TOTAL=$((TOTAL+1)); PASS=$((PASS+1)); echo -e "  ${GREEN}✓${RESET} ${desc}"; }
assert_fail() { local desc="$1" detail="${2:-}"; TOTAL=$((TOTAL+1)); FAIL=$((FAIL+1)); FAILURES+=("$desc"); echo -e "  ${RED}✗${RESET} ${desc}"; [[ -n "$detail" ]] && echo -e "    ${DIM}${detail}${RESET}"; }

print_test_header "Shipwright Self-Optimize Parity Tests"
setup_env

# 1. Help & error handling
out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" help 2>&1) || true
assert_contains "help shows usage" "$out" "analyze-outcome"
assert_contains "help shows tune" "$out" "tune"
if bash "$SCRIPT_DIR/sw-self-optimize.sh" bogus >/dev/null 2>&1; then
    assert_fail "unknown subcommand exits non-zero"
else
    assert_pass "unknown subcommand exits non-zero"
fi

# 2. Missing state file rejected
if bash "$SCRIPT_DIR/sw-self-optimize.sh" analyze-outcome "$TEST_TEMP_DIR/nope.md" >/dev/null 2>&1; then
    assert_fail "missing state file exits non-zero"
else
    assert_pass "missing state file exits non-zero"
fi

# 3. Analyze valid pipeline state file
state_file="$TEST_TEMP_DIR/state.md"
cat > "$state_file" <<'EOF'
issue: #42
template: standard
status: success
iterations: 8
cost: $2.50
complexity: 5
model: sonnet
labels: bug,backend
stages:
  intake: complete
  build: complete
  test: success
EOF
out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" analyze-outcome "$state_file" 2>&1) || true
assert_contains "analyze-outcome emits structured outcome JSON" "$out" '"template":"standard"'

# 4. Tune generates template-weights.json (.weights), iteration-model.json (flat), and last-report.txt
out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" tune 2>&1) || true
assert_contains "tune renders report" "$out" "Self-Optimization Report"
if [[ -f "$TEMPLATE_WEIGHTS_FILE" ]] && jq -e '.weights.standard.weight > 1' "$TEMPLATE_WEIGHTS_FILE" >/dev/null 2>&1; then
    assert_pass "template-weights.json has .weights wrapper"
else
    assert_fail "template-weights.json has .weights wrapper"
fi
if [[ -f "$ITERATION_MODEL_FILE" ]] && jq -e '.complexity_5 == 8' "$ITERATION_MODEL_FILE" >/dev/null 2>&1; then
    assert_pass "iteration-model.json has flat complexity bucket"
else
    assert_fail "iteration-model.json has flat complexity bucket"
fi
if [[ -f "$OPTIMIZATION_DIR/last-report.txt" ]]; then
    assert_pass "tune creates last-report.txt"
else
    assert_fail "tune creates last-report.txt"
fi

# 5. Report, quality-index, context-efficiency, ingest-retro, evolve-memory
out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" report 2>&1) || true
assert_contains "report shows analyzed outcomes" "$out" "Outcomes analyzed"

out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" quality-index 2>&1) || true
assert_contains "quality-index prints score" "$out" "Quality Index"

echo '{"type":"context.budget","utilization_pct":92,"trim_ratio":12}' > "$EVENTS_FILE"
out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" context-efficiency 2>&1) || true
assert_contains "context-efficiency detects high utilization" "$out" "high_utilization"

out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" ingest-retro 2>&1) || true
assert_contains "ingest-retro succeeds" "$out" "ingest-retro"

out=$(bash "$SCRIPT_DIR/sw-self-optimize.sh" evolve-memory 2>&1) || true
assert_contains "evolve-memory succeeds" "$out" "evolve-memory"

# 6. Concurrent tune invocations stay atomic without corrupting JSON
for i in 1 2 3; do
    bash "$SCRIPT_DIR/sw-self-optimize.sh" tune >/dev/null 2>&1 &
done
wait
if jq empty "$TEMPLATE_WEIGHTS_FILE" >/dev/null 2>&1 && jq empty "$ITERATION_MODEL_FILE" >/dev/null 2>&1; then
    assert_pass "concurrent tune runs preserve valid atomic JSON"
else
    assert_fail "concurrent tune runs preserve valid atomic JSON"
fi

print_test_results
