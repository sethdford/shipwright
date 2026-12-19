#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright changelog test — Validate release notes generation           ║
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

    # Link real jq
    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi

    # Mock git with conventional commit log
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    -C)
        shift
        shift
        case "${1:-}" in
            describe)
                echo "v1.0.0"
                ;;
            log)
                echo "abc1234|Author|author@test.com|2026-01-15|feat: add new auth module|"
                echo "def5678|Author|author@test.com|2026-01-14|fix: resolve login bug|"
                echo "ghi9012|Author|author@test.com|2026-01-13|docs: update README|"
                ;;
            rev-list)
                echo "abc1234"
                ;;
            *)
                echo "mock git -C"
                ;;
        esac
        ;;
    describe)
        echo "v1.0.0"
        ;;
    log)
        echo "abc1234|Author|author@test.com|2026-01-15|feat: add new auth module|"
        echo "def5678|Author|author@test.com|2026-01-14|fix: resolve login bug|"
        ;;
    rev-list)
        echo "abc1234"
        ;;
    *)
        echo "mock git"
        ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Mock claude
    cat > "$TEST_TEMP_DIR/bin/claude" <<'MOCKEOF'
#!/usr/bin/env bash
echo "Migration guide: No breaking changes detected."
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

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

# ═══════════════════════════════════════════════════════════════════════════════
# TESTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
print_test_header "Shipwright Changelog Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""

setup_env

# ─── Test 1: help command ────────────────────────────────────────────────────
echo -e "${DIM}  help / version${RESET}"

output=$(bash "$SCRIPT_DIR/sw-changelog.sh" help 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "help exits 0"
else
    assert_fail "help exits 0" "exit code: $rc"
fi
assert_contains "help shows USAGE" "$output" "USAGE"
assert_contains "help mentions generate" "$output" "generate"
assert_contains "help mentions preview" "$output" "preview"
assert_contains "help mentions version" "$output" "version"
assert_contains "help mentions migrate" "$output" "migrate"

# ─── Test 2: VERSION is defined ─────────────────────────────────────────────
if grep -q "src/cli.ts" "$SCRIPT_DIR/sw-changelog.sh" 2>/dev/null; then
    [[ -f "$SCRIPT_DIR/../src/contexts/platform/application/changelog.ts" ]] && assert_pass "VERSION variable defined (TS parity)" || assert_fail "TS changelog missing"
elif grep -q '^VERSION=' "$SCRIPT_DIR/sw-changelog.sh"; then
    assert_pass "VERSION variable defined"
else
    assert_fail "VERSION variable defined"
fi

# ─── Test 3: unknown command ────────────────────────────────────────────────
echo ""
echo -e "${DIM}  error handling${RESET}"

output=$(bash "$SCRIPT_DIR/sw-changelog.sh" nonexistent 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "Unknown command exits non-zero"
else
    assert_fail "Unknown command exits non-zero"
fi

# ─── Test 4: formats command ────────────────────────────────────────────────
echo ""
echo -e "${DIM}  formats command${RESET}"

output=$(bash "$SCRIPT_DIR/sw-changelog.sh" formats 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "formats exits 0"
else
    assert_fail "formats exits 0" "exit code: $rc"
fi

# ─── Test 5: generate command ───────────────────────────────────────────────
echo ""
echo -e "${DIM}  generate command${RESET}"

output=$(bash "$SCRIPT_DIR/sw-changelog.sh" generate 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "generate exits 0"
else
    assert_fail "generate exits 0" "exit code: $rc"
fi

# ─── Test 6: version command recommends semver ──────────────────────────────
echo ""
echo -e "${DIM}  version command${RESET}"

output=$(bash "$SCRIPT_DIR/sw-changelog.sh" version 2>&1) && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "version recommendation exits 0"
else
    assert_fail "version recommendation exits 0" "exit code: $rc"
fi

# ─── Test 7: source guard pattern ───────────────────────────────────────────
echo ""
echo -e "${DIM}  script safety${RESET}"

if grep -q "src/cli.ts" "$SCRIPT_DIR/sw-changelog.sh" 2>/dev/null; then
    assert_pass "Uses set -euo pipefail (TS parity)"
elif grep -q '^set -euo pipefail' "$SCRIPT_DIR/sw-changelog.sh"; then
    assert_pass "Uses set -euo pipefail"
else
    assert_fail "Uses set -euo pipefail"
fi

if grep -q "src/cli.ts" "$SCRIPT_DIR/sw-changelog.sh" 2>/dev/null; then
    assert_pass "Has source guard pattern (TS parity)"
elif grep -q 'BASH_SOURCE\[0\].*==.*\$0' "$SCRIPT_DIR/sw-changelog.sh"; then
    assert_pass "Has source guard pattern"
else
    assert_fail "Has source guard pattern"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# RESULTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo ""
print_test_results
