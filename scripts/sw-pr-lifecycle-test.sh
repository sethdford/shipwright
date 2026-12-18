#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright pr-lifecycle test — Validate autonomous PR management       ║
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
    mkdir -p "$TEST_TEMP_DIR/repo/.claude"
    mkdir -p "$TEST_TEMP_DIR/repo/scripts/lib"

    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls chmod; do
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

    cat > "$TEST_TEMP_DIR/bin/gh" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    pr)
        case "${2:-}" in
            view) echo '{"number":42,"title":"Test PR","body":"closes #10","state":"OPEN","headRefName":"feat/test","baseRefName":"main","statusCheckRollup":[],"reviews":[],"commits":[],"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z","mergeStateStatus":"CLEAN","reviewDecision":"PENDING"}' ;;
            list) echo '[]' ;;
            diff)
                if [[ "${MOCK_DIFF_ISSUES:-}" == "true" ]]; then
                    printf 'diff --git a/file.ts b/file.ts\n+// TODO fix\n+console.log("debug");\n'
                else
                    printf 'diff --git a/file.sh b/file.sh\n+added line\n-removed line\n'
                fi
                ;;
            comment) echo "comment posted" ;;
            merge) echo "merged" ;;
            checks) echo '[]' ;;
            close) echo "closed" ;;
        esac ;;
    issue)
        case "${2:-}" in
            comment) echo "comment posted" ;;
            view) echo '{"body":"closes #10"}' ;;
        esac ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/gh"

    for mock in claude tmux; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

    echo '{"pr_lifecycle":{"auto_merge_enabled":"false","stale_days":"14"}}' > "$TEST_TEMP_DIR/repo/.claude/daemon-config.json"

    if [[ -f "$SCRIPT_DIR/lib/compat.sh" ]]; then
        cp "$SCRIPT_DIR/lib/compat.sh" "$TEST_TEMP_DIR/repo/scripts/lib/compat.sh"
        cp "$SCRIPT_DIR/lib/models.sh" "$TEST_TEMP_DIR/repo/scripts/lib/"
    fi

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export REPO_DIR="$TEST_TEMP_DIR/repo"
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

SRC="$SCRIPT_DIR/sw-pr-lifecycle.sh"

echo ""
print_test_header "Shipwright PR Lifecycle Test Suite"
echo ""

setup_env

# ─── 1. Help Output ──────────────────────────────────────────────────────────
echo -e "${BOLD}  Help Output${RESET}"

help_output=$(bash "$SRC" help 2>&1) || true
assert_contains "help mentions review command" "$help_output" "review"
assert_contains "help mentions merge command" "$help_output" "merge"
assert_contains "help mentions cleanup command" "$help_output" "cleanup"
assert_contains "help mentions status command" "$help_output" "status"
assert_contains "help mentions patrol command" "$help_output" "patrol"

help_flag_output=$(bash "$SRC" --help 2>&1) || true
assert_contains "--help works" "$help_flag_output" "review"
echo ""

# ─── 2. Error Handling ───────────────────────────────────────────────────────
echo -e "${BOLD}  Error Handling${RESET}"

if ! bash "$SRC" nonexistent-cmd 2>/dev/null; then
    assert_pass "unknown command exits non-zero"
else
    assert_fail "unknown command exits non-zero"
fi

unknown_output=$(bash "$SRC" nonexistent-cmd 2>&1) || true
assert_contains "unknown command shows error" "$unknown_output" "Unknown command"
echo ""

# ─── 3. Default Behavior ─────────────────────────────────────────────────────
echo -e "${BOLD}  Default Behavior${RESET}"

default_output=$(bash "$SRC" 2>&1) || true
assert_contains "no-arg defaults to help" "$default_output" "review"
echo ""

# ─── 4. Argument Validation ──────────────────────────────────────────────────
echo -e "${BOLD}  Argument Validation${RESET}"

if ! bash "$SRC" review 2>/dev/null; then
    assert_pass "review without PR number exits non-zero"
else
    assert_fail "review without PR number exits non-zero"
fi

review_no_arg=$(bash "$SRC" review 2>&1) || true
assert_contains "review without arg shows error" "$review_no_arg" "PR number required"

if ! bash "$SRC" merge 2>/dev/null; then
    assert_pass "merge without PR number exits non-zero"
else
    assert_fail "merge without PR number exits non-zero"
fi

merge_no_arg=$(bash "$SRC" merge 2>&1) || true
assert_contains "merge without arg shows error" "$merge_no_arg" "PR number required"
echo ""

# ─── 5. Review Subcommand (clean & quality issues) ───────────────────────────
echo -e "${BOLD}  Review Subcommand${RESET}"

review_clean=$(bash "$SRC" review 42 2>&1) || true
assert_contains "review clean diff completes with 0 issues" "$review_clean" "0 issues found"

review_dirty=$(MOCK_DIFF_ISSUES=true bash "$SRC" review 42 2>&1) || true
assert_contains "review detects TODO and console.log issues" "$review_dirty" "2 issues found"
echo ""

# ─── 6. Merge Guard (auto_merge_enabled=false) ───────────────────────────────
echo -e "${BOLD}  Merge Configuration Guard${RESET}"

merge_rc=0
merge_disabled=$(bash "$SRC" merge 42 2>&1) || merge_rc=$?
if [[ "$merge_rc" -ne 0 ]]; then
    assert_pass "merge exits non-zero when auto_merge_enabled is false"
else
    assert_fail "merge exits non-zero when auto_merge_enabled is false"
fi
assert_contains "merge reports disabled config" "$merge_disabled" "Auto-merge is disabled"
echo ""

# ─── 7. Cleanup Subcommand ───────────────────────────────────────────────────
echo -e "${BOLD}  Cleanup Subcommand${RESET}"

cleanup_output=$(bash "$SRC" cleanup 2>&1) || true
assert_contains "cleanup runs" "$cleanup_output" "stale"
echo ""

# ─── 8. Status Subcommand ────────────────────────────────────────────────────
echo -e "${BOLD}  Status Subcommand${RESET}"

status_output=$(bash "$SRC" status 2>&1) || true
assert_contains "status shows PR info" "$status_output" "Pull Requests"
echo ""

# ─── 9. Patrol Subcommand ────────────────────────────────────────────────────
echo -e "${BOLD}  Patrol Subcommand${RESET}"

patrol_output=$(bash "$SRC" patrol 2>&1) || true
assert_contains "patrol runs all phases" "$patrol_output" "PR lifecycle patrol complete"
echo ""

echo ""
print_test_results
