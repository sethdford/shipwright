#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright ps test — Validate agent process status display             ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"

    # Link real utilities
    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls; do
        command -v "$cmd" &>/dev/null && ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
    done

    # Mock git
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then echo "/tmp/mock-repo"
        elif [[ "${2:-}" == "--abbrev-ref" ]]; then echo "main"
        else echo "abc1234"; fi ;;
    *) echo "mock git: $*" ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Mock gh, claude
    for mock in gh claude; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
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

# ═══════════════════════════════════════════════════════════════════════════════
# Tests
# ═══════════════════════════════════════════════════════════════════════════════

SRC="$SCRIPT_DIR/sw-ps.sh"

echo ""
print_test_header "Shipwright PS Test Suite"
echo ""

# ─── 1. No tmux → Graceful Output ────────────────────────────────────────────
echo -e "${BOLD}  No tmux Sessions${RESET}"

setup_env

cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes) exit 0 ;;
    *) echo "mock tmux: $*" ;;
esac
exit 0
MOCKEOF
chmod +x "$TEST_TEMP_DIR/bin/tmux"

ps_output=$(bash "$SRC" 2>&1) || true
assert_contains "shows no-agents message" "$ps_output" "No Claude team windows found"
assert_contains "suggests starting session" "$ps_output" "shipwright session"
assert_contains "shows empty summary" "$ps_output" "No active agents."

echo ""

# ─── 2. With Agent Sessions ──────────────────────────────────────────────────
echo -e "${BOLD}  With Agent Sessions${RESET}"

cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes)
        echo "claude-team|leader|12345|claude|1|30|0|%1"
        echo "claude-team|builder|12346|node|0|120|0|%2"
        echo "claude-team|tester|12347|bash|0|500|0|%3"
        ;;
    *) echo "mock tmux: $*" ;;
esac
exit 0
MOCKEOF
chmod +x "$TEST_TEMP_DIR/bin/tmux"

ps_agents_output=$(bash "$SRC" 2>&1) || true
assert_contains "shows team window name" "$ps_agents_output" "claude-team"
assert_contains "shows AGENT header" "$ps_agents_output" "AGENT"
assert_contains "shows PID header" "$ps_agents_output" "PID"
assert_contains "shows STATUS header" "$ps_agents_output" "STATUS"
assert_contains "shows running summary count" "$ps_agents_output" "2 running"
assert_contains "shows idle summary count" "$ps_agents_output" "1 idle"
assert_contains "shows total count" "$ps_agents_output" "(3 total)"
assert_contains "displays stable pane IDs" "$ps_agents_output" "%1"

echo ""

# ─── 3. Filters Non-Claude Windows ───────────────────────────────────────────
echo -e "${BOLD}  Window Filtering${RESET}"

cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes)
        echo "other-window|pane1|99999|bash|1|10|0|%10"
        echo "claude-dev|agent1|11111|claude|1|5|0|%11"
        ;;
    *) echo "mock tmux: $*" ;;
esac
exit 0
MOCKEOF
chmod +x "$TEST_TEMP_DIR/bin/tmux"

filter_output=$(bash "$SRC" 2>&1) || true
assert_contains "shows claude- windows" "$filter_output" "claude-dev"

non_claude_count=$(printf '%s\n' "$filter_output" | grep -cF "other-window" 2>/dev/null) || true
if [[ "${non_claude_count:-0}" -eq 0 ]]; then
    assert_pass "filters out non-claude windows"
else
    assert_fail "filters out non-claude windows"
fi

echo ""

# ─── 4. Status Classification & Idle Formatting ──────────────────────────────
echo -e "${BOLD}  Status Classification & Idle Formatting${RESET}"

cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes)
        echo "claude-ops|active-agent|20001|npx|1|45|0|%20"
        echo "claude-ops|stale-agent|20002|claude|0|301|0|%21"
        echo "claude-ops|dead-agent|20003|node|0|4000|1|%22"
        echo "claude-ops|shell-agent|20004|zsh|0|10|0|%23"
        ;;
    *) echo "mock tmux: $*" ;;
esac
exit 0
MOCKEOF
chmod +x "$TEST_TEMP_DIR/bin/tmux"

classify_output=$(bash "$SRC" 2>&1) || true
assert_contains "classifies active npx <300s as running" "$classify_output" "1 running"
assert_contains "classifies >300s claude and zsh shell as idle" "$classify_output" "2 idle"
assert_contains "classifies dead pane as dead" "$classify_output" "1 dead"
assert_contains "formats seconds idle" "$classify_output" "45s"
assert_contains "formats minutes idle" "$classify_output" "5m 1s"
assert_contains "formats hours idle" "$classify_output" "1h 6m"
assert_contains "passes pane IDs through" "$classify_output" "%22"

echo ""

# ─── 5. Header Display ───────────────────────────────────────────────────────
echo -e "${BOLD}  Header Display${RESET}"

cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    list-panes) echo "claude-test|leader|12345|claude|1|30|0|%1" ;;
    *) echo "mock tmux: $*" ;;
esac
exit 0
MOCKEOF
chmod +x "$TEST_TEMP_DIR/bin/tmux"

header_output=$(bash "$SRC" 2>&1) || true
assert_contains "shows Process Status header" "$header_output" "Process Status"
assert_contains "shows timestamp" "$header_output" "$(date '+%Y-%m-%d')"

echo ""

# ═══════════════════════════════════════════════════════════════════════════════
# Results
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo ""
print_test_results
