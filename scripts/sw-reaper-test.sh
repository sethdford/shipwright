#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright reaper test — Validate automatic tmux pane cleanup           ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/repo/.git"

    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls sleep kill; do
        command -v "$cmd" &>/dev/null && ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
    done

    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then echo "/tmp/mock-repo"
        elif [[ "${2:-}" == "--abbrev-ref" ]]; then echo "main"
        else echo "abc1234"; fi ;;
    remote) echo "git@github.com:test/repo.git" ;;
    log) echo "abc1234 Mock commit" ;;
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
        exit 0 ;;
    list-windows)
        if [[ -n "${MOCK_TMUX_WINDOWS:-}" ]]; then
            printf '%s\n' "$MOCK_TMUX_WINDOWS"
        fi
        exit 0 ;;
    kill-pane) exit 0 ;;
    kill-window) exit 0 ;;
    *) exit 0 ;;
esac
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/tmux"

    for mock in gh claude; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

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

echo ""
print_test_header "shipwright reaper test suite"
echo ""

setup_env

# ─── 1. Help ─────────────────────────────────────────────────────────────────
echo -e "${BOLD}  Help${RESET}"

output=$(bash "$SCRIPT_DIR/sw-reaper.sh" --help 2>&1) || true
assert_contains "help contains USAGE" "$output" "USAGE"
assert_contains "help mentions --watch" "$output" "--watch"
assert_contains "help mentions --dry-run" "$output" "--dry-run"
assert_contains "help mentions --verbose" "$output" "--verbose"
assert_contains "help mentions --interval" "$output" "--interval"
assert_contains "help mentions --grace-period" "$output" "--grace-period"
assert_contains "help mentions --log-file" "$output" "--log-file"
assert_contains "help mentions DETECTION ALGORITHM" "$output" "DETECTION ALGORITHM"

output=$(bash "$SCRIPT_DIR/sw-reaper.sh" -h 2>&1) || true
assert_contains "-h flag works" "$output" "USAGE"

if bash "$SCRIPT_DIR/sw-reaper.sh" --help >/dev/null 2>&1; then
    assert_pass "--help exits 0"
else
    assert_fail "--help exits 0"
fi
echo ""

# ─── 2. Error Handling ───────────────────────────────────────────────────────
echo -e "${BOLD}  Error Handling${RESET}"

if bash "$SCRIPT_DIR/sw-reaper.sh" --nonexistent 2>/dev/null; then
    assert_fail "unknown option exits non-zero"
else
    assert_pass "unknown option exits non-zero"
fi

output=$(bash "$SCRIPT_DIR/sw-reaper.sh" --nonexistent 2>&1) || true
assert_contains "unknown option shows error" "$output" "Unknown option"

if bash "$SCRIPT_DIR/sw-reaper.sh" --log-file 2>/dev/null; then
    assert_fail "--log-file without value exits non-zero"
else
    assert_pass "--log-file without value exits non-zero"
fi
echo ""

# ─── 3. One-shot Mode ────────────────────────────────────────────────────────
echo -e "${BOLD}  One-shot Mode${RESET}"

output=$(bash "$SCRIPT_DIR/sw-reaper.sh" 2>&1) || true
assert_contains "one-shot shows Agent Panes header" "$output" "Agent Panes"
assert_contains "one-shot shows Empty Windows header" "$output" "Empty Windows"
assert_contains "one-shot shows Team Directories header" "$output" "Team Directories"
assert_contains "one-shot shows healthy message" "$output" "healthy"
echo ""

# ─── 4. Dry-run & Detection Behavior ─────────────────────────────────────────
echo -e "${BOLD}  Dry-run & Detection Behavior${RESET}"

output=$(bash "$SCRIPT_DIR/sw-reaper.sh" --dry-run 2>&1) || true
assert_contains "dry-run shows scan output" "$output" "dry-run"

mkdir -p "$HOME/.claude/teams/stale-team"
panes="claude-alpha|worker-done|101|bash|0|45|0|%1
claude-alpha|worker-live|102|claude|1|45|0|%2"
det_out=$(MOCK_TMUX_PANES="$panes" bash "$SCRIPT_DIR/sw-reaper.sh" --dry-run --verbose 2>&1) || true
assert_contains "dry-run flags idle shell pane to reap" "$det_out" "Would reap:"
assert_contains "dry-run skips running claude agent" "$det_out" "agent running (claude)"
assert_contains "dry-run detects orphaned team dir" "$det_out" "Would remove team dir:"
echo ""

echo ""
print_test_results
