#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright github-checks test — Validate Checks API CLI parity          ║
# ║  Help · List · Create · 403 handling · NO_GITHUB guard · Repo detection  ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

# Prevent inherited NO_GITHUB from breaking mock-gh tests;
# the specific NO_GITHUB guard tests re-export it.
unset NO_GITHUB 2>/dev/null || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    TEST_TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sw-github-checks-test.XXXXXX")
    export SHIPWRIGHT_INTELLIGENCE_CACHE="$TEST_TEMP_DIR/project/.claude/intelligence-cache.json"
    mkdir -p "$TEST_TEMP_DIR/repo/scripts/lib"
    mkdir -p "$TEST_TEMP_DIR/norepo"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/repo/.claude/pipeline-artifacts"
    mkdir -p "$TEST_TEMP_DIR/bin"

    cp "$SCRIPT_DIR/sw-github-checks.sh" "$TEST_TEMP_DIR/repo/scripts/"
    chmod +x "$TEST_TEMP_DIR/repo/scripts/sw-github-checks.sh"
    touch "$TEST_TEMP_DIR/repo/scripts/lib/compat.sh"
    [[ -f "$SCRIPT_DIR/lib/helpers.sh" ]] && cp "$SCRIPT_DIR/lib/helpers.sh" "$TEST_TEMP_DIR/repo/scripts/lib/"
    [[ -f "$SCRIPT_DIR/lib/gh-write.sh" ]] && cp "$SCRIPT_DIR/lib/gh-write.sh" "$TEST_TEMP_DIR/repo/scripts/lib/"

    git -C "$TEST_TEMP_DIR/repo" init --quiet 2>/dev/null || true
    git -C "$TEST_TEMP_DIR/repo" remote add origin "https://github.com/testowner/testrepo.git" 2>/dev/null || true

    cat > "$TEST_TEMP_DIR/bin/gh" <<'MOCKEOF'
#!/usr/bin/env bash
echo "$@" >> "${MOCK_GH_LOG:-/dev/null}"
if [[ " $* " == *" --input "* ]]; then
    cat > "${MOCK_GH_STDIN:-/dev/null}" 2>/dev/null || true
fi
if [[ "${MOCK_GH_FAIL:-}" == "true" ]]; then
    echo '{"message":"Resource not accessible by integration"}' >&2
    exit 1
fi
if [[ -n "${MOCK_GH_RESPONSE:-}" ]]; then
    echo "$MOCK_GH_RESPONSE"
else
    echo '{"id": 12345, "name": "test-check", "status": "in_progress"}'
fi
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/gh"

    if ! command -v jq &>/dev/null; then
        echo -e "${RED}${BOLD}✗${RESET} jq is required for checks tests"
        exit 1
    fi
}

cleanup_env() {
    if [[ -n "${TEST_TEMP_DIR:-}" && -d "$TEST_TEMP_DIR" ]]; then
        rm -rf "$TEST_TEMP_DIR"
    fi
}
trap 'cleanup_env; sw_test_teardown' EXIT

run_checks_cli() {
    HOME="$TEST_TEMP_DIR/home" \
    PATH="$TEST_TEMP_DIR/bin:$PATH" \
    REPO_DIR="${CHECK_REPO_DIR:-$TEST_TEMP_DIR/repo}" \
    MOCK_GH_LOG="$TEST_TEMP_DIR/gh-calls.log" \
    MOCK_GH_STDIN="$TEST_TEMP_DIR/gh-stdin.log" \
        bash "$TEST_TEMP_DIR/repo/scripts/sw-github-checks.sh" "$@"
}

run_test() {
    local test_name="$1"
    local test_fn="$2"
    TOTAL=$((TOTAL + 1))

    echo -ne "  ${CYAN}▸${RESET} ${test_name}... "

    local result=0
    "$test_fn" || result=$?

    if [[ "$result" -eq 0 ]]; then
        echo -e "${GREEN}✓${RESET}"
        PASS=$((PASS + 1))
    else
        echo -e "${RED}✗ FAILED${RESET}"
        FAIL=$((FAIL + 1))
        FAILURES+=("$test_name")
    fi
}

test_help_output() {
    local out
    out=$(run_checks_cli --help 2>&1)
    echo "$out" | grep -F "shipwright checks" >/dev/null
    echo "$out" | grep -F "list" >/dev/null
    echo "$out" | grep -F "create" >/dev/null
}

test_unknown_command_fails() {
    local out rc=0
    out=$(run_checks_cli bogus-subcmd 2>&1) || rc=$?
    [[ "$rc" -ne 0 ]]
    echo "$out" | grep -F "Unknown command" >/dev/null
}

test_list_runs_parses() {
    export MOCK_GH_FAIL=""
    export MOCK_GH_RESPONSE='{"check_runs":[{"id":111,"name":"build","status":"completed","conclusion":"success","started_at":"2026-01-01T00:00:00Z","completed_at":"2026-01-01T00:05:00Z"},{"id":222,"name":"test","status":"in_progress","conclusion":null,"started_at":"2026-01-01T00:00:00Z","completed_at":null}]}'
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local out
    out=$(run_checks_cli list abc123 2>&1)
    echo "$out" | grep -F "Check Runs (2)" >/dev/null
    echo "$out" | grep -F "build" >/dev/null
    echo "$out" | grep -F "test" >/dev/null
    grep -F "repos/testowner/testrepo/commits/abc123/check-runs" "$TEST_TEMP_DIR/gh-calls.log" >/dev/null
}

test_list_runs_empty() {
    export MOCK_GH_FAIL=""
    export MOCK_GH_RESPONSE='{"check_runs":[]}'
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local out
    out=$(run_checks_cli list abc123 2>&1)
    echo "$out" | grep -F "No check runs found" >/dev/null
}

test_list_runs_handles_403() {
    export MOCK_GH_FAIL="true"
    export MOCK_GH_RESPONSE=""
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local out
    out=$(run_checks_cli list abc123 2>&1)
    echo "$out" | grep -F "No check runs found" >/dev/null
}

test_list_respects_no_github() {
    export MOCK_GH_FAIL=""
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local out
    out=$(NO_GITHUB=true run_checks_cli list abc123 2>&1)
    echo "$out" | grep -F "No check runs found" >/dev/null
    local call_count
    call_count=$(wc -l < "$TEST_TEMP_DIR/gh-calls.log" | tr -d ' ')
    [[ "$call_count" -eq 0 ]]
}

test_create_run_returns_id() {
    export MOCK_GH_FAIL=""
    export MOCK_GH_RESPONSE='{"id": 99887, "name": "shipwright/build", "status": "in_progress"}'
    : > "$TEST_TEMP_DIR/gh-calls.log"
    : > "$TEST_TEMP_DIR/gh-stdin.log"

    local out
    out=$(run_checks_cli create abc123 "shipwright/build" 2>&1)
    echo "$out" | grep -F "Created check run: 99887" >/dev/null
    grep -F "repos/testowner/testrepo/check-runs" "$TEST_TEMP_DIR/gh-calls.log" >/dev/null
    grep -F "POST" "$TEST_TEMP_DIR/gh-calls.log" >/dev/null
    grep -F "shipwright/build" "$TEST_TEMP_DIR/gh-stdin.log" >/dev/null
}

test_create_missing_args_fails() {
    local out rc=0
    out=$(run_checks_cli create abc123 2>&1) || rc=$?
    [[ "$rc" -ne 0 ]]
    echo "$out" | grep -F "Usage" >/dev/null
}

test_create_run_handles_403() {
    export MOCK_GH_FAIL="true"
    export MOCK_GH_RESPONSE=""
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local out rc=0
    out=$(run_checks_cli create abc123 "test-check" 2>&1) || rc=$?
    [[ "$rc" -ne 0 ]]
    echo "$out" | grep -F "Failed to create check run" >/dev/null
}

test_create_respects_no_github() {
    export MOCK_GH_FAIL=""
    : > "$TEST_TEMP_DIR/gh-calls.log"

    local rc=0
    NO_GITHUB=true run_checks_cli create abc123 "test-check" >/dev/null 2>&1 || rc=$?
    [[ "$rc" -ne 0 ]]
    local call_count
    call_count=$(wc -l < "$TEST_TEMP_DIR/gh-calls.log" | tr -d ' ')
    [[ "$call_count" -eq 0 ]]
}

test_missing_git_remote_fails() {
    local out rc=0
    out=$(CHECK_REPO_DIR="$TEST_TEMP_DIR/norepo" run_checks_cli list abc123 2>&1) || rc=$?
    [[ "$rc" -ne 0 ]]
    echo "$out" | grep -F "Could not detect owner/repo" >/dev/null
}

echo ""
echo -e "${CYAN}${BOLD}╔═══════════════════════════════════════════════════╗${RESET}"
echo -e "${CYAN}${BOLD}║  shipwright github-checks — Test Suite            ║${RESET}"
echo -e "${CYAN}${BOLD}╚═══════════════════════════════════════════════════╝${RESET}"
echo ""

echo -e "${DIM}Setting up test environment...${RESET}"
setup_env
echo ""

echo -e "${PURPLE}${BOLD}CLI Help & Dispatch${RESET}"
run_test "help: prints usage and commands" test_help_output
run_test "unknown subcommand: exits non-zero" test_unknown_command_fails
run_test "missing git remote: reports detection error" test_missing_git_remote_fails
echo ""

echo -e "${PURPLE}${BOLD}Check Run Listing & Creation${RESET}"
run_test "list: parses check runs response" test_list_runs_parses
run_test "list: handles empty check runs" test_list_runs_empty
run_test "list: handles 403 gracefully" test_list_runs_handles_403
run_test "create: posts check run and prints ID" test_create_run_returns_id
run_test "create: validates required arguments" test_create_missing_args_fails
run_test "create: handles 403 failure cleanly" test_create_run_handles_403
echo ""

echo -e "${PURPLE}${BOLD}NO_GITHUB Guard${RESET}"
run_test "list: NO_GITHUB skips gh calls" test_list_respects_no_github
run_test "create: NO_GITHUB skips gh calls" test_create_respects_no_github
echo ""

echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════${RESET}"
if [[ "$FAIL" -eq 0 ]]; then
    echo -e "${GREEN}${BOLD}  All ${TOTAL} tests passed${RESET}"
else
    echo -e "${RED}${BOLD}  ${FAIL} of ${TOTAL} tests failed${RESET}"
    echo ""
    for f in "${FAILURES[@]}"; do
        echo -e "  ${RED}✗${RESET} $f"
    done
fi
echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════${RESET}"
echo ""

exit "$FAIL"
