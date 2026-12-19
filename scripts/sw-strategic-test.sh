#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright strategic test — Validate strategic intelligence agent       ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

# setup_env re-exports SCRIPT_DIR to the mock repo (sw-strategic.sh reads it to
# resolve its own siblings), which would make every `$SCRIPT_DIR/sw-strategic.sh`
# invocation below point at a file that does not exist. Keep the real location
# separately and always launch the script under test from here.
REAL_SCRIPT_DIR="$SCRIPT_DIR"

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/home/.claude"
    mkdir -p "$TEST_TEMP_DIR/repo/scripts"
    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi
    cat > "$TEST_TEMP_DIR/bin/sqlite3" <<'MOCK'
#!/usr/bin/env bash
echo ""
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/sqlite3"
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCK'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then echo "/tmp/mock-repo"
        else echo "abc1234"; fi ;;
    *) echo "" ;;
esac
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/git"
    cat > "$TEST_TEMP_DIR/bin/gh" <<'MOCK'
#!/usr/bin/env bash
case "${1:-}" in
    issue)
        case "${2:-}" in
            list) echo '[]' ;;
            create) echo "https://github.com/test/repo/issues/99" ;;
            *) echo '[]' ;;
        esac ;;
    label) exit 0 ;;
    *) echo '[]' ;;
esac
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/gh"
    cat > "$TEST_TEMP_DIR/bin/claude" <<'MOCK'
#!/usr/bin/env bash
echo "Mock claude response"
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/claude"
    cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
    chmod +x "$TEST_TEMP_DIR/bin/tmux"
    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
    export REPO_DIR="$TEST_TEMP_DIR/repo"
    export SCRIPT_DIR="$TEST_TEMP_DIR/repo/scripts"
    export EVENTS_FILE="$TEST_TEMP_DIR/home/.shipwright/events.jsonl"

    # Create mock scripts to count
    for i in 1 2 3 4 5; do
        echo '#!/usr/bin/env bash' > "$TEST_TEMP_DIR/repo/scripts/sw-test${i}.sh"
    done
    # Create one test file
    echo '#!/usr/bin/env bash' > "$TEST_TEMP_DIR/repo/scripts/sw-test1-test.sh"

    # Create STRATEGY.md
    echo "# Strategy" > "$TEST_TEMP_DIR/repo/STRATEGY.md"
    echo "P0: Reliability" >> "$TEST_TEMP_DIR/repo/STRATEGY.md"
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

assert_pass() { local desc="$1"; TOTAL=$((TOTAL+1)); PASS=$((PASS+1)); echo -e "  ${GREEN}✓${RESET} ${desc}"; }
assert_fail() { local desc="$1" detail="${2:-}"; TOTAL=$((TOTAL+1)); FAIL=$((FAIL+1)); FAILURES+=("$desc"); echo -e "  ${RED}✗${RESET} ${desc}"; [[ -n "$detail" ]] && echo -e "    ${DIM}${detail}${RESET}"; }
echo ""
print_test_header "Shipwright Strategic Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""
setup_env

# ─── Test 1: Help ────────────────────────────────────────────────────
echo -e "${BOLD}  Help${RESET}"
output=$(bash "$REAL_SCRIPT_DIR/sw-strategic.sh" help 2>&1) || true
assert_contains "help shows usage" "$output" "Usage"
assert_contains "help shows commands" "$output" "Commands"

# ─── Test 2: Unknown command ─────────────────────────────────────────
output=$(bash "$REAL_SCRIPT_DIR/sw-strategic.sh" nonexistent 2>&1) || true
assert_contains "unknown command shows error" "$output" "Unknown command"

# ─── Test 3: Source script (bash) or wrap CLI (TS stub) ──────────────
echo -e "${BOLD}  Sourced Functions${RESET}"
if grep -q "exec bun" "$REAL_SCRIPT_DIR/sw-strategic.sh" 2>/dev/null; then
    strategic_check_cooldown() { EVENTS_FILE="$EVENTS_FILE" bash "$REAL_SCRIPT_DIR/sw-strategic.sh" cooldown >/dev/null; }
    strategic_gather_context() { bash "$REAL_SCRIPT_DIR/sw-strategic.sh" context; }
    strategic_build_prompt() { bash "$REAL_SCRIPT_DIR/sw-strategic.sh" prompt; }
    strategic_parse_and_create() { bash "$REAL_SCRIPT_DIR/sw-strategic.sh" parse "$1"; }
    strategic_status() { EVENTS_FILE="$EVENTS_FILE" bash "$REAL_SCRIPT_DIR/sw-strategic.sh" status; }
else
    source "$REAL_SCRIPT_DIR/sw-strategic.sh" 2>/dev/null || true
fi

# ─── Test 4: strategic_check_cooldown with no events ────────────────
if strategic_check_cooldown 2>/dev/null; then
    assert_pass "cooldown passes with no events file"
else
    assert_fail "cooldown passes with no events file" "returned non-zero"
fi

# ─── Test 5: strategic_check_cooldown with recent event ─────────────
local_epoch=$(date +%s)
echo "{\"ts\":\"2026-01-01T00:00:00Z\",\"ts_epoch\":${local_epoch},\"type\":\"strategic.cycle_complete\"}" > "$EVENTS_FILE"
if strategic_check_cooldown 2>/dev/null; then
    assert_fail "cooldown blocks after recent cycle" "should have returned non-zero"
else
    assert_pass "cooldown blocks after recent cycle"
fi

# ─── Test 6: strategic_check_cooldown with old event ────────────────
old_epoch=$((local_epoch - 20000))
echo "{\"ts\":\"2026-01-01T00:00:00Z\",\"ts_epoch\":${old_epoch},\"type\":\"strategic.cycle_complete\"}" > "$EVENTS_FILE"
if strategic_check_cooldown 2>/dev/null; then
    assert_pass "cooldown passes after old cycle"
else
    assert_fail "cooldown passes after old cycle" "should have returned zero"
fi

# ─── Test 7: strategic_gather_context produces output ────────────────
echo -e "${BOLD}  Context Gathering${RESET}"
context_output=$(strategic_gather_context 2>/dev/null) || true
assert_contains "gather_context includes TOTAL_SCRIPTS" "$context_output" "TOTAL_SCRIPTS="
assert_contains "gather_context includes TOTAL_TESTS" "$context_output" "TOTAL_TESTS="
assert_contains "gather_context includes UNTESTED_COUNT" "$context_output" "UNTESTED_COUNT="
assert_contains "gather_context includes SUCCESS_RATE" "$context_output" "SUCCESS_RATE="
assert_contains "gather_context includes PIPELINES_COMPLETED" "$context_output" "PIPELINES_COMPLETED="
assert_contains "gather_context includes COMMON_FAILURES" "$context_output" "COMMON_FAILURES="

# ─── Test 8: strategic_build_prompt produces prompt ──────────────────
echo -e "${BOLD}  Prompt Building${RESET}"
prompt_output=$(strategic_build_prompt 2>/dev/null) || true
assert_contains "build_prompt includes strategy content" "$prompt_output" "Strategy"
assert_contains "build_prompt includes format instructions" "$prompt_output" "ISSUE_TITLE"
assert_contains "build_prompt includes rules" "$prompt_output" "Rules"
assert_contains "build_prompt includes Current Codebase" "$prompt_output" "Current Codebase"
assert_contains "build_prompt includes Recent Pipeline Performance" "$prompt_output" "Recent Pipeline Performance"
assert_contains "build_prompt includes Platform Health" "$prompt_output" "Platform Health"
assert_contains "build_prompt includes Past Strategic" "$prompt_output" "Past Strategic"

# ─── Test 9: strategic_parse_and_create with mock response ───────────
echo -e "${BOLD}  Parse & Create${RESET}"
mock_response="ISSUE_TITLE: Test improvement
PRIORITY: P1
COMPLEXITY: standard
STRATEGY_AREA: P0: Reliability
DESCRIPTION: This is a test improvement for reliability.
ACCEPTANCE: - Tests pass
- Coverage above 80%
---"
result=$(strategic_parse_and_create "$mock_response" 2>/dev/null) || true
created="${result%%:*}"
assert_eq "parse creates 1 issue (dry-run)" "1" "$created"

# ─── Test 10: Status with no events ─────────────────────────────────
echo -e "${BOLD}  Status${RESET}"
echo "" > "$EVENTS_FILE"
output=$(strategic_status 2>&1) || true
assert_contains "status shows header" "$output" "Strategic Agent Status"

# ─── Test 11: Status with cycle events ──────────────────────────────
echo "{\"ts\":\"2026-02-15T10:00:00Z\",\"ts_epoch\":${local_epoch},\"type\":\"strategic.cycle_complete\",\"issues_created\":2,\"issues_skipped\":1}" > "$EVENTS_FILE"
output=$(strategic_status 2>&1) || true
assert_contains "status shows last run" "$output" "Last run"

# ─── Test 11b: Status with full fixture (cycle + issue_created) ─────────
cat > "$EVENTS_FILE" <<'EVFIX'
{"ts":"2026-02-15T10:00:00Z","ts_epoch":1739617200,"type":"strategic.cycle_complete","issues_created":2,"issues_skipped":1}
{"ts":"2026-02-15T09:00:00Z","type":"strategic.issue_created","title":"Test issue 1"}
{"ts":"2026-02-14T10:00:00Z","type":"strategic.issue_created","title":"Test issue 2"}
EVFIX
output=$(strategic_status 2>&1) || true
assert_contains "status with fixture shows Total created" "$output" "Total created"
assert_contains "status with fixture shows Total cycles" "$output" "Total cycles"
assert_contains "status with fixture shows Cooldown" "$output" "Cooldown"

# ─── Test 11c: strategic outcomes command ───────────────────────────
echo -e "${BOLD}  Outcomes${RESET}"
output=$(bash "$REAL_SCRIPT_DIR/sw-strategic.sh" outcomes 2>&1) || true
assert_contains "outcomes shows header" "$output" "Strategic Outcomes"
assert_contains "outcomes with no data shows message" "$output" "No outcomes"

# With fixture
mkdir -p "$HOME/.shipwright/strategic"
echo '{"issue":1,"title":"Shipped improvement","outcome":"shipped","success":true,"tracked_at":"2026-02-18T00:00:00Z"}' >> "$HOME/.shipwright/strategic/outcomes.jsonl"
echo '{"issue":2,"title":"Failed attempt","outcome":"closed_unshipped","success":false,"tracked_at":"2026-02-18T00:00:00Z"}' >> "$HOME/.shipwright/strategic/outcomes.jsonl"
output=$(bash "$REAL_SCRIPT_DIR/sw-strategic.sh" outcomes 2>&1) || true
assert_contains "outcomes with fixture shows shipped" "$output" "Shipped"
assert_contains "outcomes with fixture shows failed" "$output" "Closed unshipped"

# ─── Test 12: Run without CLAUDE_CODE_OAUTH_TOKEN ────────────────────
echo -e "${BOLD}  Run Guard${RESET}"
echo "" > "$EVENTS_FILE"  # Clear cooldown so token check is reached
unset CLAUDE_CODE_OAUTH_TOKEN 2>/dev/null || true
output=$(bash "$REAL_SCRIPT_DIR/sw-strategic.sh" run 2>&1) || true
assert_contains "run without token shows error" "$output" "CLAUDE_CODE_OAUTH_TOKEN"

echo ""
echo ""
print_test_results
