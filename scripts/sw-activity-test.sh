#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright activity test — Validate live agent activity stream          ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    TEST_TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sw-activity-test.XXXXXX")
    # Scripts under test read and write the intelligence cache here, not in the repo (#8609).
    export SHIPWRIGHT_INTELLIGENCE_CACHE="$TEST_TEMP_DIR/project/.claude/intelligence-cache.json"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/repo/.git"

    # Link real utilities
    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls tac shasum; do
        command -v "$cmd" &>/dev/null && ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
    done
    if [[ ! -x "$TEST_TEMP_DIR/bin/tac" ]]; then
        printf '#!/usr/bin/env bash\nexec tail -r "$@"\n' > "$TEST_TEMP_DIR/bin/tac"
        chmod +x "$TEST_TEMP_DIR/bin/tac"
    fi

    # Mock git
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

    # Mock gh, claude, tmux
    for mock in gh claude tmux; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

# ─── Setup ────────────────────────────────────────────────────────────────────
setup_env

SRC="$SCRIPT_DIR/sw-activity.sh"

print_test_header "Shipwright Activity Tests"

# ─── 1. Help ─────────────────────────────────────────────────────────────────
echo -e "${BOLD}  Help Output${RESET}"

HELP_OUT=$(bash "$SRC" help 2>&1) || true

assert_contains "help exits 0 and contains USAGE" "$HELP_OUT" "USAGE"
assert_contains "help lists 'watch' subcommand" "$HELP_OUT" "watch"
assert_contains "help lists 'snapshot' subcommand" "$HELP_OUT" "snapshot"
assert_contains "help lists 'history' subcommand" "$HELP_OUT" "history"
assert_contains "help lists 'stats' subcommand" "$HELP_OUT" "stats"
assert_contains "help lists 'agents' subcommand" "$HELP_OUT" "agents"

HELP2=$(bash "$SRC" --help 2>&1) || true
assert_contains "--help alias works" "$HELP2" "USAGE"

echo ""

# ─── 2. Error Handling ───────────────────────────────────────────────────────
echo -e "${BOLD}  Error Handling${RESET}"

if bash "$SRC" nonexistent-cmd 2>/dev/null; then
    assert_fail "Unknown command exits non-zero"
else
    assert_pass "Unknown command exits non-zero"
fi

echo ""

# ─── 3. Snapshot / Stats / Agents require events file ────────────────────────
echo -e "${BOLD}  Subcommands Without Events File${RESET}"

rm -f "$HOME/.shipwright/events.jsonl"

if bash "$SRC" snapshot 2>/dev/null; then
    assert_fail "snapshot exits non-zero with no events"
else
    assert_pass "snapshot exits non-zero with no events"
fi

if bash "$SRC" stats 2>/dev/null; then
    assert_fail "stats exits non-zero with no events"
else
    assert_pass "stats exits non-zero with no events"
fi

if bash "$SRC" agents 2>/dev/null; then
    assert_fail "agents exits non-zero with no events"
else
    assert_pass "agents exits non-zero with no events"
fi

echo ""

# ─── 4. Stats, History, Formatting, Snapshot, and Agents with seeded events ──
echo -e "${BOLD}  Seeded Events Behavioral Parity${RESET}"

cat > "$HOME/.shipwright/events.jsonl" <<'EOF'
{"ts":"2026-01-15T10:00:00Z","ts_epoch":1768480800,"type":"pipeline.started","agent":"builder1","pipeline":"standard"}
{"ts":"2026-01-15T10:01:00Z","ts_epoch":1768480860,"type":"stage.started","agent":"builder1","stage":"build"}
{"ts":"2026-01-15T10:05:00Z","ts_epoch":1768481100,"type":"commit","agent":"builder1","message":"Add feature"}
{"ts":"2026-01-15T10:10:00Z","ts_epoch":1768481400,"type":"test.passed","agent":"tester1","count":"42"}
{"ts":"2026-01-15T10:15:00Z","ts_epoch":1768481700,"type":"pipeline.completed","agent":"builder1","result":"success"}
EOF

STATS_OUT=$(bash "$SRC" stats 2>/dev/null) || true
assert_contains "stats shows Total Events: 5" "$STATS_OUT" "Total Events:"
assert_contains "stats counts 5 total events" "$STATS_OUT" "5"
assert_contains "stats shows Commits count" "$STATS_OUT" "Commits:"
assert_contains "stats shows Pipelines count" "$STATS_OUT" "Pipelines:"
assert_contains "stats shows Unique Agents" "$STATS_OUT" "Unique Agents:"

HIST_OUT=$(bash "$SRC" history all 2>&1) || true
assert_contains "history all shows activity header" "$HIST_OUT" "Activity from"
assert_contains "history formats timestamp stripping T and Z" "$HIST_OUT" "2026-01-15 10:05:00"
assert_contains "history renders commit icon" "$HIST_OUT" "📦"
assert_contains "history renders test.passed icon" "$HIST_OUT" "✅"
assert_contains "history renders stage.started message" "$HIST_OUT" "Started build stage"

SNAP_OUT=$(bash "$SRC" snapshot 2>&1) || true
assert_contains "snapshot shows snapshot header" "$SNAP_OUT" "activity snapshot"
assert_contains "snapshot includes builder1" "$SNAP_OUT" "builder1"

AGENTS_OUT=$(bash "$SRC" agents 2>&1) || true
assert_contains "agents shows known agents header" "$AGENTS_OUT" "Known agents"
assert_contains "agents includes tester1" "$AGENTS_OUT" "tester1"

echo ""

print_test_results
