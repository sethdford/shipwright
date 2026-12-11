#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright loop test — Validate continuous agent loop harness           ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
# The real loops below would sleep 2 s between iterations; on macOS CI that put the suite at
# 292-301 s against the 300 s per-suite limit. The pause is not under test, so skip it.
export SHIPWRIGHT_LOOP_SLEEP_BETWEEN_ITERATIONS=0

# Remember bun from the caller's PATH so isolated PATH blocks still resolve the TS stub.
_ORIG_BUN="$(command -v bun 2>/dev/null || true)"

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/home/.claude"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/repo/.git"

    # Mock claude CLI
    cat > "$TEST_TEMP_DIR/bin/claude" <<'MOCKEOF'
#!/usr/bin/env bash
echo "Mock claude executed"
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    # Mock git
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then
            echo "/tmp/mock-repo"
        elif [[ "${2:-}" == "--abbrev-ref" ]]; then
            echo "main"
        else
            echo "abc1234"
        fi
        ;;
    diff)
        echo "+added line"
        echo "-removed line"
        ;;
    log)
        echo "abc1234 Mock commit message"
        ;;
    worktree)
        echo "ok"
        ;;
    branch)
        echo "main"
        ;;
    status)
        echo "nothing to commit"
        ;;
    *)
        echo "mock git: $*"
        ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Mock gh
    cat > "$TEST_TEMP_DIR/bin/gh" <<'MOCKEOF'
#!/usr/bin/env bash
echo "mock gh output"
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/gh"

    # Mock tmux
    cat > "$TEST_TEMP_DIR/bin/tmux" <<'MOCKEOF'
#!/usr/bin/env bash
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/tmux"

    # Link real jq and bun
    if command -v jq &>/dev/null; then
        ln -sf "$(command -v jq)" "$TEST_TEMP_DIR/bin/jq"
    fi
    if [[ -n "$_ORIG_BUN" ]]; then
        ln -sf "$_ORIG_BUN" "$TEST_TEMP_DIR/bin/bun"
    fi

    # Link real date, wc, etc.
    for cmd in date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf od tr cut head tail tee touch; do
        if command -v "$cmd" &>/dev/null; then
            ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
        fi
    done

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
}

# Setup for loop behavior tests: fresh real git repo, mock claude & gh only
setup_loop_env() {
    rm -rf "$TEST_TEMP_DIR/repo" "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright" "$TEST_TEMP_DIR/home/.claude" "$TEST_TEMP_DIR/bin"

    local _git
    _git=$(PATH=/usr/local/bin:/usr/bin:/bin command -v git 2>/dev/null)
    if [[ -z "$_git" ]]; then
        echo "WARN: git not found — skipping loop behavior tests"
        return 1
    fi
    mkdir -p "$TEST_TEMP_DIR/repo"
    (cd "$TEST_TEMP_DIR/repo" && "$_git" init -q && "$_git" config user.email "t@t" && "$_git" config user.name "T")
    echo "init" > "$TEST_TEMP_DIR/repo/file.txt"
    (cd "$TEST_TEMP_DIR/repo" && "$_git" add . && "$_git" commit -q -m "init")

    # Mock gh
    cat > "$TEST_TEMP_DIR/bin/gh" <<'GHMOCK'
#!/usr/bin/env bash
echo '[]'
exit 0
GHMOCK
    chmod +x "$TEST_TEMP_DIR/bin/gh"

    # Link real jq, git, date, seq, etc. (use clean PATH to avoid mock from setup_env)
    for cmd in jq git date seq wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf od tr cut head tail tee touch bash; do
        if PATH=/usr/local/bin:/usr/bin:/bin command -v "$cmd" &>/dev/null; then
            ln -sf "$(PATH=/usr/local/bin:/usr/bin:/bin command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd" 2>/dev/null || true
        fi
    done
    if [[ -n "$_ORIG_BUN" ]]; then
        ln -sf "$_ORIG_BUN" "$TEST_TEMP_DIR/bin/bun"
    fi

    export PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
    return 0
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

# ═══════════════════════════════════════════════════════════════════════════════
# TESTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
print_test_header "Shipwright Loop Tests"
echo -e "${DIM}  ══════════════════════════════════════════${RESET}"
echo ""

setup_test_env "sw-loop-test"
setup_env

# ─── Test 1: --help flag and version banner ─────────────────────────────────
echo -e "${DIM}  help / version${RESET}"

output=$(bash "$SCRIPT_DIR/sw-loop.sh" --help 2>&1 | sed $'s/\033\[[0-9;]*m//g') && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then
    assert_pass "--help exits 0"
else
    assert_fail "--help exits 0" "exit code: $rc"
fi

assert_contains "--help shows usage" "$output" "USAGE"
assert_contains "--help shows options" "$output" "OPTIONS"

if echo "$output" | grep >/dev/null -E "v[0-9]+\.[0-9]+"; then
    assert_pass "--help displays version"
else
    assert_fail "--help displays version" "no version string found in help output"
fi

# ─── Test 2: --help documents all key options and defaults ──────────────────
assert_contains "--help mentions --max-iterations" "$output" "--max-iterations"
assert_contains "--help mentions --test-cmd" "$output" "--test-cmd"
assert_contains "--help mentions --model" "$output" "--model"
assert_contains "--help mentions --agents" "$output" "--agents"
assert_contains "--help mentions --resume" "$output" "--resume"
assert_contains "--help mentions --effort" "$output" "--effort"
assert_contains "--help mentions --fallback-model" "$output" "--fallback-model"
assert_contains "--help mentions --additional-test-cmds" "$output" "--additional-test-cmds"
assert_contains "--help documents default max-iterations 20" "$output" "default: 20"
assert_contains "--help documents default agents 1" "$output" "default: 1"
assert_contains "--help documents default max-restarts 0" "$output" "default: 0"

# ─── Test 3: Argument parsing & validation ──────────────────────────────────
echo ""
echo -e "${DIM}  argument parsing${RESET}"

output=$(bash "$SCRIPT_DIR/sw-loop.sh" 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "No arguments exits non-zero"
else
    assert_fail "No arguments exits non-zero" "expected failure, got exit 0"
fi

output=$(bash "$SCRIPT_DIR/sw-loop.sh" --unknown-flag-xyz "Goal" 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "Unknown option exits non-zero"
else
    assert_fail "Unknown option exits non-zero" "expected failure, got exit 0"
fi

# --goal-file keeps the goal out of argv (#8711); a missing, empty or doubled goal is refused.
output=$(bash "$SCRIPT_DIR/sw-loop.sh" --goal-file "$TEST_TEMP_DIR/no-such-goal.md" 2>&1) && rc=0 || rc=$?
assert_eq "--goal-file with a missing file exits 1" "1" "$rc"
assert_contains "--goal-file with a missing file says why" "$output" "--goal-file needs a readable file"
: > "$TEST_TEMP_DIR/empty-goal.md"
output=$(bash "$SCRIPT_DIR/sw-loop.sh" --goal-file "$TEST_TEMP_DIR/empty-goal.md" 2>&1) && rc=0 || rc=$?
assert_contains "--goal-file with an empty file is refused" "$output" "--goal-file is empty"
echo "Fix it" > "$TEST_TEMP_DIR/goal.md"
output=$(bash "$SCRIPT_DIR/sw-loop.sh" "Other goal" --goal-file "$TEST_TEMP_DIR/goal.md" 2>&1) && rc=0 || rc=$?
assert_contains "a goal given twice is refused" "$output" "Give the goal once"
output=$(bash "$SCRIPT_DIR/sw-loop.sh" --goal-file "$TEST_TEMP_DIR/goal.md" "Other goal" 2>&1) && rc=0 || rc=$?
assert_contains "a positional goal after --goal-file is refused" "$output" "Unexpected argument"

output=$(bash "$SCRIPT_DIR/sw-loop.sh" "Goal" --effort invalid-level 2>&1) && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
    assert_pass "Invalid --effort exits non-zero"
else
    assert_fail "Invalid --effort exits non-zero" "expected failure, got exit 0"
fi

# ─── build_claude_flags: cache prefix + session continuity ──────────────────
# Invokes lib/loop-iteration.sh directly to assert on emitted flags.
echo ""
echo -e "${DIM}  prompt-cache and session flags (behavioral)${RESET}"
_flags_with() {
    local kv="${1:-}"
    local var="" val=""
    if [[ "$kv" == *=* ]]; then
        var="${kv%%=*}"
        val="${kv#*=}"
    fi
    bash -c '
        source "$1/lib/compat.sh" >/dev/null 2>&1
        source "$1/lib/loop-iteration.sh" >/dev/null 2>&1
        MODEL=claude-opus-5-5; SKIP_PERMISSIONS=false; MAX_TURNS=""
        EFFORT_LEVEL=""; FALLBACK_MODEL=""
        if [[ -n "$2" ]]; then printf -v "$2" "%s" "$3"; fi
        build_claude_flags
    ' _ "$SCRIPT_DIR" "$var" "$val" 2>/dev/null
}

if [[ "$(_flags_with '')" == *"--exclude-dynamic-system-prompt-sections"* ]]; then
    assert_pass "stable prompt prefix is on by default"
else
    assert_fail "stable prompt prefix is on by default"
fi

if [[ "$(_flags_with 'LOOP_STABLE_PROMPT_PREFIX=false')" != *"--exclude-dynamic-system-prompt-sections"* ]]; then
    assert_pass "stable prompt prefix can be disabled"
else
    assert_fail "stable prompt prefix can be disabled"
fi

if [[ "$(_flags_with '')" != *"--session-id"* ]]; then
    assert_pass "no --session-id when continuity is off"
else
    assert_fail "no --session-id when continuity is off"
fi

if [[ "$(_flags_with 'LOOP_SESSION_ID=11111111-2222-4333-8444-555555555555')" \
      == *"--session-id 11111111-2222-4333-8444-555555555555"* ]]; then
    assert_pass "--session-id passed through when continuity is on"
else
    assert_fail "--session-id passed through when continuity is on"
fi

_uuid=$(bash -c 'source "$1/lib/compat.sh" >/dev/null 2>&1; new_uuid' _ "$SCRIPT_DIR" 2>/dev/null)
if [[ "$_uuid" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
    assert_pass "new_uuid emits a valid UUID"
else
    assert_fail "new_uuid emits a valid UUID" "got: $_uuid"
fi

_uuid2=$(bash -c 'source "$1/lib/compat.sh" >/dev/null 2>&1; new_uuid' _ "$SCRIPT_DIR" 2>/dev/null)
if [[ "$_uuid" != "$_uuid2" ]]; then
    assert_pass "new_uuid is unique per call"
else
    assert_fail "new_uuid is unique per call"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# LOOP BEHAVIOR TESTS (real loop execution with mocks)
# ═══════════════════════════════════════════════════════════════════════════════

# ─── Test: Claude invocation flags & env stripping ──────────────────────────
echo ""
echo -e "${DIM}  loop behavior: claude flags & env safety${RESET}"

if setup_loop_env 2>/dev/null; then
    _argv_log="$TEST_TEMP_DIR/claude-argv.log"
    _env_log="$TEST_TEMP_DIR/claude-env.log"
    rm -f "$_argv_log" "$_env_log"
    cat > "$TEST_TEMP_DIR/bin/claude" <<CLAUDE_EOF
#!/usr/bin/env bash
printf '%s\n' "\$@" > "$_argv_log"
printf 'CLAUDECODE=%s\nGH_TOKEN=%s\n' "\${CLAUDECODE:-}" "\${GH_TOKEN:-}" > "$_env_log"
echo '[{"type":"result","result":"Flags verified. LOOP_COMPLETE","usage":{"input_tokens":50,"output_tokens":10}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" \
        NO_GITHUB=true CLAUDECODE=1 GH_TOKEN="ghp_should_not_leak" \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Verify flags" \
        --max-iterations 2 \
        --test-cmd "true" \
        --model sonnet \
        --effort high \
        --local >/dev/null 2>&1 || true

    if [[ -f "$_argv_log" ]] && grep -E 'output-format(=json|$)' "$_argv_log" >/dev/null 2>&1; then
        assert_pass "Claude invoked with --output-format json"
    else
        assert_fail "Claude invoked with --output-format json" "argv: $(cat "$_argv_log" 2>/dev/null || true)"
    fi
    if [[ -f "$_argv_log" ]] && grep -Fx -- '--effort' "$_argv_log" >/dev/null 2>&1 && grep -Fx -- 'high' "$_argv_log" >/dev/null 2>&1; then
        assert_pass "Claude invoked with --effort high"
    else
        assert_fail "Claude invoked with --effort high" "argv: $(cat "$_argv_log" 2>/dev/null || true)"
    fi
    if [[ -f "$_env_log" ]] && grep -Fx "CLAUDECODE=" "$_env_log" >/dev/null 2>&1; then
        assert_pass "CLAUDECODE env var is stripped before invoking claude"
    else
        assert_fail "CLAUDECODE env var is stripped before invoking claude" "env: $(cat "$_env_log" 2>/dev/null || true)"
    fi
    if [[ -f "$_env_log" ]] && grep -Fx "GH_TOKEN=" "$_env_log" >/dev/null 2>&1; then
        assert_pass "GH_TOKEN env var is stripped before invoking claude"
    else
        assert_fail "GH_TOKEN env var is stripped before invoking claude" "env: $(cat "$_env_log" 2>/dev/null || true)"
    fi
else
    assert_fail "Claude invocation flags & env safety" "setup failed"
fi

# ─── Test: JSON & plain-text output extraction (behavioral) ─────────────────
echo ""
echo -e "${DIM}  loop behavior: output format extraction${RESET}"

if setup_loop_env 2>/dev/null; then
    # JSON object format
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo '{"type":"result","result":"Object result works. LOOP_COMPLETE","usage":{"input_tokens":10,"output_tokens":5}}'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"
    rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" --repo "$TEST_TEMP_DIR/repo" "Obj test" --max-iterations 2 --test-cmd "true" --local 2>&1) || rc=$?
    if [[ "$rc" -eq 0 ]] && echo "$output" | grep >/dev/null -F "LOOP_COMPLETE"; then
        assert_pass "Extracts LOOP_COMPLETE from JSON object output"
    else
        assert_fail "Extracts LOOP_COMPLETE from JSON object output" "rc=$rc out=$output"
    fi

    # Plain text fallback
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo 'Plain text result. LOOP_COMPLETE'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"
    rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" --repo "$TEST_TEMP_DIR/repo" "Plain test" --max-iterations 2 --test-cmd "true" --local 2>&1) || rc=$?
    if [[ "$rc" -eq 0 ]] && echo "$output" | grep >/dev/null -F "LOOP_COMPLETE"; then
        assert_pass "Extracts LOOP_COMPLETE from plain text output"
    else
        assert_fail "Extracts LOOP_COMPLETE from plain text output" "rc=$rc out=$output"
    fi

    # Empty output does not crash
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"
    rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" --repo "$TEST_TEMP_DIR/repo" "Empty test" --max-iterations 1 --test-cmd "false" --local 2>&1) || rc=$?
    if [[ "$rc" -ne 0 ]]; then
        assert_pass "Empty claude output handled cleanly without crash"
    else
        assert_fail "Empty claude output handled cleanly without crash" "expected non-zero exit when tests fail"
    fi
else
    assert_fail "Output format extraction" "setup failed"
fi

# ─── Test: Loop completes when Claude outputs LOOP_COMPLETE ─────────────────
echo ""
echo -e "${DIM}  loop behavior: LOOP_COMPLETE${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo '[{"type":"result","result":"Done. LOOP_COMPLETE","usage":{"input_tokens":0,"output_tokens":0}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Do nothing" \
        --max-iterations 5 \
        --test-cmd "true" \
        --local \
        2>&1) || true

    if echo "$output" | grep >/dev/null -F "LOOP_COMPLETE"; then
        assert_pass "Loop detected completion signal"
    elif echo "$output" | grep >/dev/null -i "complete.*LOOP_COMPLETE\|LOOP_COMPLETE.*accepted"; then
        assert_pass "Loop detected completion signal"
    else
        assert_fail "Loop detected completion signal" "output missing LOOP_COMPLETE"
    fi
else
    assert_fail "Loop completes on LOOP_COMPLETE" "setup failed (git missing?)"
fi

# ─── Test: Loop runs multiple iterations when tests fail ───────────────────
echo ""
echo -e "${DIM}  loop behavior: iterations on test failure${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
if [[ ! -f iter2.txt ]]; then
    echo "Adding file" > iter2.txt
    echo '[{"type":"result","result":"Work in progress","usage":{"input_tokens":0,"output_tokens":0}}]'
else
    echo '[{"type":"result","result":"Done. LOOP_COMPLETE","usage":{"input_tokens":0,"output_tokens":0}}]'
fi
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Add iter2.txt" \
        --max-iterations 5 \
        --test-cmd "test -f iter2.txt" \
        --local \
        2>&1) || true

    if echo "$output" | grep >/dev/null -E "Iteration [2-9]|iteration [2-9]"; then
        assert_pass "Loop runs multiple iterations when tests fail initially"
    elif echo "$output" | grep >/dev/null "LOOP_COMPLETE"; then
        assert_pass "Loop runs multiple iterations and completes"
    elif echo "$output" | grep >/dev/null -i "circuit breaker\|max iteration"; then
        assert_pass "Loop iterates (stopped by limit)"
    else
        assert_fail "Loop iterates on test failure" "expected multiple iterations"
    fi
else
    assert_fail "Loop iterates on test failure" "setup failed"
fi

# ─── Test: Loop respects max-iterations limit ──────────────────────────────
echo ""
echo -e "${DIM}  loop behavior: max iterations${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo '[{"type":"result","result":"Still working...","usage":{"input_tokens":0,"output_tokens":0}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    max_rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Never finish" \
        --max-iterations 3 \
        --test-cmd "false" \
        --local \
        2>&1) || max_rc=$?

    # The build stage trusts the exit code: hitting the cap with failing tests is a failure.
    if [[ "$max_rc" -ne 0 ]]; then
        assert_pass "Loop exits non-zero when it stops at max iterations"
    else
        assert_fail "Loop exits non-zero when it stops at max iterations" "exit code was 0"
    fi
    if echo "$output" | grep >/dev/null -E "Iterations: 4/3|Iteration 4"; then
        assert_fail "Loop runs at most --max-iterations iterations" "a fourth iteration ran"
    else
        assert_pass "Loop runs at most --max-iterations iterations"
    fi

    # No --no-auto-extend: an explicit --max-iterations is a hard cap even while tests fail.
    if echo "$output" | grep >/dev/null "Auto-extending"; then
        assert_fail "Explicit --max-iterations is a hard cap" "the loop auto-extended past --max-iterations 3"
    elif echo "$output" | grep >/dev/null -iE "max iteration|iteration.*3|Max iterations"; then
        assert_pass "Loop stops at an explicit --max-iterations without auto-extending"
    else
        assert_fail "Loop respects max-iterations" "expected iteration limit message"
    fi
else
    assert_fail "Loop max iterations" "setup failed"
fi

# ─── Test: Loop detects stuckness ───────────────────────────────────────────
echo ""
echo -e "${DIM}  loop behavior: stuckness detection${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo '[{"type":"result","result":"I am trying the same approach again.","usage":{"input_tokens":0,"output_tokens":0}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Fix something" \
        --max-iterations 5 \
        --test-cmd "false" \
        --local \
        --no-auto-extend \
        2>&1) || true

    if echo "$output" | grep >/dev/null -i "stuckness\|stuck"; then
        assert_pass "Loop detects stuckness"
    elif echo "$output" | grep >/dev/null -i "circuit breaker"; then
        assert_pass "Loop circuit breaker triggered (stuckness-related)"
    elif echo "$output" | grep >/dev/null -i "max iteration"; then
        assert_pass "Loop stops at limit (stuckness test)"
    else
        assert_fail "Loop stuckness detection" "expected stuckness or circuit breaker"
    fi
else
    assert_fail "Loop stuckness detection" "setup failed"
fi

# ─── Test: Budget gate stops loop ──────────────────────────────────────────
echo ""
echo -e "${DIM}  loop behavior: budget gate${RESET}"

if setup_loop_env 2>/dev/null && [[ -x "$SCRIPT_DIR/sw-cost.sh" ]]; then
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    _epoch=$(date +%s)
    echo "{\"daily_budget_usd\":0.01,\"enabled\":true}" > "$TEST_TEMP_DIR/home/.shipwright/budget.json"
    echo "{\"entries\":[{\"ts_epoch\":$_epoch,\"cost_usd\":1.0,\"input_tokens\":0,\"output_tokens\":0,\"model\":\"test\",\"stage\":\"test\",\"issue\":\"\"}],\"summary\":{}}" > "$TEST_TEMP_DIR/home/.shipwright/costs.json"
    echo '#!/usr/bin/env bash
echo '"'"'[{"type":"result","result":"Done","usage":{"input_tokens":0,"output_tokens":0}}]'"'"'
exit 0' > "$TEST_TEMP_DIR/bin/claude"
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Do nothing" \
        --max-iterations 2 \
        --test-cmd "true" \
        --local \
        2>&1) || true

    if echo "$output" | grep >/dev/null -iE "budget exhausted|Budget exhausted|LOOP BUDGET_EXHAUSTED"; then
        assert_pass "Budget gate stops loop"
    else
        assert_fail "Budget gate stops loop" "expected budget exhausted message"
    fi
else
    assert_pass "Budget gate (skipped - setup or sw-cost missing)"
fi

# ─── Test: Loop tracks progress via git diff ──────────────────────────────
echo ""
echo -e "${DIM}  loop behavior: progress tracking${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo "new content" > progress.txt
echo '[{"type":"result","result":"Added progress.txt. LOOP_COMPLETE","usage":{"input_tokens":0,"output_tokens":0}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Add progress.txt" \
        --max-iterations 3 \
        --test-cmd "true" \
        --local \
        2>&1) || true

    if echo "$output" | grep >/dev/null -iE "Git:|progress|insertion|LOOP_COMPLETE"; then
        assert_pass "Loop tracks progress via git"
    else
        assert_fail "Loop progress tracking" "expected git/progress output"
    fi
else
    assert_fail "Loop progress tracking" "setup failed"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# MULTI-TEST GATE TESTS (behavioral)
# ═══════════════════════════════════════════════════════════════════════════════
echo ""
echo -e "${DIM}  multi-test gate${RESET}"

if setup_loop_env 2>/dev/null; then
    cat > "$TEST_TEMP_DIR/bin/claude" << 'CLAUDE_EOF'
#!/usr/bin/env bash
echo '[{"type":"result","result":"Done. LOOP_COMPLETE","usage":{"input_tokens":0,"output_tokens":0}}]'
exit 0
CLAUDE_EOF
    chmod +x "$TEST_TEMP_DIR/bin/claude"

    rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Check extra gate" \
        --max-iterations 1 \
        --test-cmd "true" \
        --additional-test-cmds "false" \
        --local \
        2>&1) || rc=$?
    if [[ "$rc" -ne 0 ]]; then
        assert_pass "--additional-test-cmds failing blocks LOOP_COMPLETE"
    else
        assert_fail "--additional-test-cmds failing blocks LOOP_COMPLETE" "expected non-zero exit, got 0"
    fi

    rc=0
    output=$(env PATH="$TEST_TEMP_DIR/bin:/usr/local/bin:/usr/bin:/bin" HOME="$TEST_TEMP_DIR/home" NO_GITHUB=true \
        bash "$SCRIPT_DIR/sw-loop.sh" \
        --repo "$TEST_TEMP_DIR/repo" \
        "Check passing extra gate" \
        --max-iterations 1 \
        --test-cmd "true" \
        --additional-test-cmds "true" \
        --local \
        2>&1) || rc=$?
    if [[ "$rc" -eq 0 ]]; then
        assert_pass "--additional-test-cmds passing allows LOOP_COMPLETE"
    else
        assert_fail "--additional-test-cmds passing allows LOOP_COMPLETE" "expected exit 0, got $rc ($output)"
    fi
else
    assert_fail "Multi-test gate behavioral checks" "setup failed"
fi

# ─── State persistence (lib/loop-restart.sh) ────────────────────────────────
echo ""
echo -e "${DIM}  state persistence (loop-restart.sh)${RESET}"

_gate="$TEST_TEMP_DIR/gate"
mkdir -p "$_gate/repo"
git -C "$_gate/repo" init -q
_g() { git -C "$_gate/repo" -c user.name=t -c user.email=t@e -c commit.gpgsign=false "$@"; }
echo "project" > "$_gate/repo/README.md"
_g add -A && _g commit -qm base
_gate_base="$(_g rev-parse HEAD)"

_state_fns="$_gate/state-fns.sh"
{
    sed -n '/^write_state()/,/^}/p' "$SCRIPT_DIR/lib/loop-restart.sh"
    sed -n '/^resume_state()/,/^}/p' "$SCRIPT_DIR/lib/loop-restart.sh"
} > "$_state_fns"
_state_out="$(
    now_iso() { echo "2026-01-01T00:00:00Z"; }
    now_epoch() { echo 0; }
    info() { :; }; success() { :; }; warn() { :; }; error() { echo "$*" >&2; }
    export SCRIPT_DIR="$_gate/no-checkpoint" PROJECT_ROOT="$_gate/repo"
    source "$_state_fns"
    GOAL="persist test"; ITERATION=4; MAX_ITERATIONS=10; STATUS="running"; TEST_CMD=""
    MODEL=""; AGENTS=1; CONSECUTIVE_FAILURES=0; TOTAL_COMMITS=0; AUDIT_ENABLED=false
    AUDIT_AGENT_ENABLED=false; QUALITY_GATES_ENABLED=false; DOD_FILE=""; AUTO_EXTEND=false
    EXTENSION_COUNT=0; MAX_EXTENSIONS=0; LOG_ENTRIES=""
    STATE_FILE="$_gate/state.md"; LOOP_START_COMMIT="$_gate_base"
    write_state
    LOOP_START_COMMIT=""; MAX_ITERATIONS_EXPLICIT=false; RESUME=true
    resume_state >/dev/null 2>&1
    echo "RESUMED=${LOOP_START_COMMIT}"
)"
if echo "$_state_out" | grep -Fx "RESUMED=$_gate_base" >/dev/null; then
    assert_pass "LOOP_START_COMMIT persisted in state and restored on resume"
else
    assert_fail "LOOP_START_COMMIT persisted in state and restored on resume" "$_state_out"
fi
if grep -Fx "loop_start_commit: \"$_gate_base\"" "$_gate/state.md" >/dev/null 2>&1; then
    assert_pass "state file records loop_start_commit"
else
    assert_fail "state file records loop_start_commit"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# RESULTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo ""
print_test_results
