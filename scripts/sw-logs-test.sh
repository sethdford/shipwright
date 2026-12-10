#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright logs test — Validate agent pane log viewing, searching,     ║
# ║  capturing, and error handling.                                         ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright/logs"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/repo/.git"

    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls stat xargs; do
        command -v "$cmd" &>/dev/null && ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
    done

    cp "$SCRIPT_DIR/sw-logs.sh" "$TEST_TEMP_DIR/repo/"

    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then echo "/tmp/mock-repo"
        elif [[ "${2:-}" == "--abbrev-ref" ]]; then echo "main"
        else echo "abc1234"; fi ;;
    remote) echo "git@github.com:test/repo.git" ;;
    *) echo "mock git: $*" ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes)
        if [[ -n "${MOCK_TMUX_PANES:-}" ]]; then
            printf '%s\n' "$MOCK_TMUX_PANES"
        fi
        exit 0
        ;;
    capture-pane)
        echo "mock captured output"
        exit 0
        ;;
    *)
        echo "mock tmux: $*"
        exit 0
        ;;
esac
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/tmux"

    for mock in gh claude; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

    mkdir -p "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam"
    echo "INFO: Starting build loop iteration 1" > "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam/builder-20260215-120000.log"
    echo "ERROR: Test failed in src/auth.ts" >> "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam/builder-20260215-120000.log"
    echo "SUCCESS: All tests passed" >> "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam/builder-20260215-120000.log"

    echo "INFO: Reviewing PR #42" > "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam/reviewer-20260215-120500.log"
    echo "WARN: Missing test coverage for edge case" >> "$TEST_TEMP_DIR/home/.shipwright/logs/claude-myteam/reviewer-20260215-120500.log"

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

assert_contains() {
    local desc="$1" haystack="$2" needle="$3"
    local _count
    _count=$(printf '%s\n' "$haystack" | grep -cF -- "$needle" 2>/dev/null) || true
    if [[ "${_count:-0}" -gt 0 ]]; then
        assert_pass "$desc"
    else
        assert_fail "$desc" "output missing: $needle"
    fi
}

setup_env
SUT="$TEST_TEMP_DIR/repo/sw-logs.sh"

echo ""
print_test_header "shipwright logs test"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""

echo -e "${BOLD}Help Output${RESET}"
help_out=$(bash "$SUT" --help 2>&1) || true
assert_contains "help contains USAGE" "$help_out" "USAGE"
assert_contains "help contains --pane option" "$help_out" "--pane"
assert_contains "help contains --follow option" "$help_out" "--follow"
assert_contains "help contains --grep option" "$help_out" "--grep"
assert_contains "help contains --capture option" "$help_out" "--capture"
assert_contains "help contains -f shorthand" "$help_out" "-f"

help_rc=0
bash "$SUT" --help >/dev/null 2>&1 || help_rc=$?
assert_eq "help exits 0" "0" "$help_rc"

help_rc2=0
bash "$SUT" -h >/dev/null 2>&1 || help_rc2=$?
assert_eq "-h exits 0" "0" "$help_rc2"

echo ""
echo -e "${BOLD}Error Handling${RESET}"
unknown_rc=0
unknown_out=$(bash "$SUT" --badopt 2>&1) || unknown_rc=$?
assert_eq "unknown option exits non-zero" "1" "$unknown_rc"
assert_contains "unknown option error" "$unknown_out" "Unknown option"

pane_missing_rc=0
pane_missing_out=$(bash "$SUT" --pane 2>&1) || pane_missing_rc=$?
assert_eq "missing --pane value exits non-zero" "1" "$pane_missing_rc"
assert_contains "missing --pane shows error" "$pane_missing_out" "--pane requires"

grep_missing_rc=0
grep_missing_out=$(bash "$SUT" --grep 2>&1) || grep_missing_rc=$?
assert_eq "missing --grep value exits non-zero" "1" "$grep_missing_rc"
assert_contains "missing --grep shows error" "$grep_missing_out" "--grep requires"

missing_team_rc=0
missing_team_out=$(bash "$SUT" nonexistent-team 2>&1) || missing_team_rc=$?
assert_eq "missing team exits non-zero" "1" "$missing_team_rc"
assert_contains "missing team shows error" "$missing_team_out" "No team panes matching"

echo ""
echo -e "${BOLD}List Logs${RESET}"
list_out=$(bash "$SUT" 2>&1) || true
assert_contains "list shows Agent Logs heading" "$list_out" "Agent Logs"
assert_contains "list shows team directory" "$list_out" "claude-myteam"

empty_home=$(mktemp -d "${TMPDIR:-/tmp}/sw-logs-empty.XXXXXX")
empty_out=$(HOME="$empty_home" bash "$SUT" 2>&1) || true
rm -rf "$empty_home"
assert_contains "missing logs dir shows hint" "$empty_out" "No logs directory yet"

echo ""
echo -e "${BOLD}Team Logs${RESET}"
team_out=$(bash "$SUT" claude-myteam 2>&1) || true
assert_contains "team logs shows team name" "$team_out" "claude-myteam"
assert_contains "team logs lists log files" "$team_out" "log file"
assert_contains "team logs shows builder log" "$team_out" "builder"

short_out=$(bash "$SUT" myteam 2>&1) || true
assert_contains "short team name resolves claude- prefix" "$short_out" "claude-myteam"

echo ""
echo -e "${BOLD}Grep Search${RESET}"
grep_out=$(bash "$SUT" claude-myteam --grep "ERROR" 2>&1) || true
assert_contains "grep finds ERROR pattern" "$grep_out" "ERROR"
assert_contains "grep shows file context" "$grep_out" "builder"

grep_nomatch=$(bash "$SUT" claude-myteam --grep "ZZZNOMATCH" 2>&1) || true
assert_contains "grep shows no matches warning" "$grep_nomatch" "No matches"

echo ""
echo -e "${BOLD}Pane Filter${RESET}"
pane_out=$(bash "$SUT" claude-myteam --pane reviewer 2>&1) || true
assert_contains "pane filter shows reviewer logs" "$pane_out" "reviewer"

pane_none=$(bash "$SUT" claude-myteam --pane "nonexistent" 2>&1) || true
assert_contains "nonexistent pane warns" "$pane_none" "No logs matching"

echo ""
echo -e "${BOLD}Capture Command${RESET}"
capture_out=$(bash "$SUT" --capture 2>&1) || true
assert_contains "capture reports status with no panes" "$capture_out" "pane"

capture_live=$(MOCK_TMUX_PANES="main:1|claude-live|%1|builder" bash "$SUT" --capture 2>&1) || true
assert_contains "capture saves claude panes" "$capture_live" "Captured 1 pane"
if ls "$TEST_TEMP_DIR/home/.shipwright/logs/claude-live"/builder-*.log >/dev/null 2>&1; then
    assert_pass "captured log file created on disk"
else
    assert_fail "captured log file created on disk"
fi

echo ""
echo ""
print_test_results
