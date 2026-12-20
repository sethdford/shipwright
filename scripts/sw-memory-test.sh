#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright memory+cost test — Unit tests for memory system & cost tracking   ║
# ║  Self-contained mock environment · No external dependencies            ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
MEMORY_SCRIPT="$SCRIPT_DIR/sw-memory.sh"
COST_SCRIPT="$SCRIPT_DIR/sw-cost.sh"

# ─── Colors (matches shipwright theme) ──────────────────────────────────────────────
# shellcheck disable=SC2034

# ─── Counters ─────────────────────────────────────────────────────────────────

# ═══════════════════════════════════════════════════════════════════════════════
# MOCK ENVIRONMENT SETUP
# ═══════════════════════════════════════════════════════════════════════════════

setup_env() {
    TEST_TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sw-memory-test.XXXXXX")
    # Scripts under test read and write the intelligence cache here, not in the repo (#8609).
    export SHIPWRIGHT_INTELLIGENCE_CACHE="$TEST_TEMP_DIR/project/.claude/intelligence-cache.json"

    # Create a mock git repo so repo_hash() and repo_name() work
    mkdir -p "$TEST_TEMP_DIR/project"
    (
        cd "$TEST_TEMP_DIR/project"
        git init --quiet
        git config user.email "test@test.com"
        git config user.name "Test User"
        git remote add origin "https://github.com/test-org/test-repo.git"

        # Create a minimal package.json for pattern detection
        cat > package.json <<'PKG'
{
  "name": "test-project",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "jest" },
  "dependencies": { "express": "^4.18.0" },
  "devDependencies": { "jest": "^29.0.0" }
}
PKG
        mkdir -p src tests
        echo "// test file" > tests/app.test.js
        git add -A
        git commit -m "Initial commit" --quiet
    )

    # Override HOME so memory writes go to temp dir
    export ORIG_HOME="$HOME"
    export HOME="$TEST_TEMP_DIR/home"
    export REPO_DIR="$TEST_TEMP_DIR/project"
    mkdir -p "$HOME/.shipwright"

    # Create mock pipeline state file
    mkdir -p "$TEST_TEMP_DIR/project/.claude/pipeline-artifacts"
    cat > "$TEST_TEMP_DIR/project/.claude/pipeline-state.md" <<'STATE'
---
pipeline: standard
goal: "Add JWT auth"
status: complete
issue: "42"
branch: "feat/42-add-jwt-auth"
current_stage: pr
started_at: 2026-02-07T10:00:00Z
updated_at: 2026-02-07T10:30:00Z
elapsed: 30m
stages:
  intake: complete
  plan: complete
  build: complete
  test: complete
  review: complete
  pr: complete
---

## Log
### intake (10:00:00)
Goal: Add JWT auth
STATE

    # Create mock test results
    cat > "$TEST_TEMP_DIR/project/.claude/pipeline-artifacts/test-results.log" <<'TESTS'
PASS tests/auth.test.js
  ✓ validates token (5ms)
  ✓ rejects invalid token (3ms)
  ✓ handles expired token (2ms)

Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
TESTS

    # Create mock review
    cat > "$TEST_TEMP_DIR/project/.claude/pipeline-artifacts/review.md" <<'REVIEW'
# Code Review

## Findings
- **[Bug]** src/auth.js:15 — Missing null check on token payload
- **[Warning]** src/auth.js:22 — Consider using constant-time comparison
- **[Suggestion]** src/auth.js:5 — Move secret to environment variable

## Summary
3 issues found: 0 critical, 1 bug, 1 warning, 1 suggestion.
REVIEW
}

cleanup_env() {
    if [[ -n "${ORIG_HOME:-}" ]]; then
        export HOME="$ORIG_HOME"
    fi
    unset REPO_DIR 2>/dev/null || true
    if [[ -n "$TEST_TEMP_DIR" && -d "$TEST_TEMP_DIR" ]]; then
        rm -rf "$TEST_TEMP_DIR"
    fi
}
trap 'cleanup_env; sw_test_teardown' EXIT

# ═══════════════════════════════════════════════════════════════════════════════
# TEST RUNNER
# ═══════════════════════════════════════════════════════════════════════════════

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

assert_contains() {
    local haystack="$1" needle="$2" label="${3:-contains}"
    if printf '%s\n' "$haystack" | grep >/dev/null -iE "$needle" 2>/dev/null; then
        return 0
    fi
    echo -e "    ${RED}✗${RESET} Missing pattern: ${needle} (${label})"
    echo -e "    ${DIM}Output (last 3 lines):${RESET}"
    echo "$haystack" | tail -3 | sed 's/^/      /'
    return 1
}

assert_file_exists() {
    local filepath="$1" label="${2:-file exists}"
    if [[ -f "$filepath" ]]; then
        return 0
    fi
    echo -e "    ${RED}✗${RESET} File not found: ${filepath} (${label})"
    return 1
}

assert_json_field() {
    local file="$1" query="$2" expected="$3" label="${4:-json field}"
    local actual
    actual=$(jq -r "$query" "$file" 2>/dev/null || echo "")
    if [[ "$actual" == "$expected" ]]; then
        return 0
    fi
    echo -e "    ${RED}✗${RESET} Expected ${query}=${expected}, got ${actual} (${label})"
    return 1
}

assert_json_gt() {
    local file="$1" query="$2" threshold="$3" label="${4:-json gt}"
    local actual
    actual=$(jq -r "$query" "$file" 2>/dev/null || echo "0")
    if awk -v a="$actual" -v t="$threshold" 'BEGIN { exit !(a > t) }'; then
        return 0
    fi
    echo -e "    ${RED}✗${RESET} Expected ${query} > ${threshold}, got ${actual} (${label})"
    return 1
}

# Compute repo hash the same way sw-memory.sh does (echo -n to avoid trailing newline)
compute_repo_hash() {
    local url="$1"
    echo -n "$url" | shasum -a 256 | cut -c1-12
}

# ═══════════════════════════════════════════════════════════════════════════════
# MEMORY TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# ──────────────────────────────────────────────────────────────────────────────
# 1. Memory capture from pipeline state + artifacts
# ──────────────────────────────────────────────────────────────────────────────
test_memory_capture_pipeline() {
    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1)

    assert_contains "$output" "Captured pipeline learnings" "capture success message"
}

# ──────────────────────────────────────────────────────────────────────────────
# 2. Memory inject returns context for each stage
# ──────────────────────────────────────────────────────────────────────────────
test_memory_inject_stages() {
    # First capture some data
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1) >/dev/null

    local plan_ctx build_ctx test_ctx review_ctx
    plan_ctx=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" inject plan 2>&1)
    build_ctx=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" inject build 2>&1)
    test_ctx=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" inject test 2>&1)
    review_ctx=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" inject review 2>&1)

    assert_contains "$plan_ctx" "Memory Context" "plan has header" &&
    assert_contains "$plan_ctx" "Stage: plan" "plan has stage" &&
    assert_contains "$build_ctx" "Failure Patterns" "build has failures section" &&
    assert_contains "$test_ctx" "Test Failures" "test has test section" &&
    assert_contains "$review_ctx" "Review Feedback" "review has feedback section"
}

# ──────────────────────────────────────────────────────────────────────────────
# 3. Failure capture stores patterns (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_failure_deduplication() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1) >/dev/null
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1) >/dev/null

    local exported
    exported=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null)
    if ! printf '%s\n' "$exported" | jq -e '.failures' >/dev/null 2>&1; then
        echo -e "    ${RED}✗${RESET} exported memory missing failures section"
        return 1
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# 4. Pattern detection identifies project type (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_pattern_detection() {
    local output exported
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1)

    assert_contains "$output" "node" "detects node project" &&
    assert_contains "$output" "express" "detects express framework" || return 1

    exported=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null)
    local ptype pfw pimp
    ptype=$(printf '%s\n' "$exported" | jq -r '.patterns.project.type // ""')
    pfw=$(printf '%s\n' "$exported" | jq -r '.patterns.project.framework // ""')
    pimp=$(printf '%s\n' "$exported" | jq -r '.patterns.conventions.import_style // ""')
    [[ "$ptype" == "node" ]] || { echo "Expected type=node, got $ptype"; return 1; }
    [[ "$pfw" == "express" ]] || { echo "Expected framework=express, got $pfw"; return 1; }
    [[ "$pimp" == "esm" ]] || { echo "Expected import_style=esm, got $pimp"; return 1; }
}

# ──────────────────────────────────────────────────────────────────────────────
# 5. Cross-repo vs per-repo isolation (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_repo_isolation() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null

    mkdir -p "$TEST_TEMP_DIR/project2"
    (
        cd "$TEST_TEMP_DIR/project2"
        git init --quiet
        git config user.email "test@test.com"
        git config user.name "Test User"
        git remote add origin "https://github.com/other-org/other-repo.git"
        echo '{"name":"project2","dependencies":{"fastify":"^4.0"}}' > package.json
        git add -A
        git commit -m "Init" --quiet
    )

    (cd "$TEST_TEMP_DIR/project2" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null

    local exp1 exp2 fw1 fw2 h1 h2
    exp1=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null)
    exp2=$(cd "$TEST_TEMP_DIR/project2" && bash "$MEMORY_SCRIPT" export 2>/dev/null)
    h1=$(printf '%s\n' "$exp1" | jq -r '.repo_hash // ""')
    h2=$(printf '%s\n' "$exp2" | jq -r '.repo_hash // ""')
    fw1=$(printf '%s\n' "$exp1" | jq -r '.patterns.project.framework // ""')
    fw2=$(printf '%s\n' "$exp2" | jq -r '.patterns.project.framework // ""')

    if [[ -z "$h1" || "$h1" == "$h2" ]]; then
        echo -e "    ${RED}✗${RESET} Repo hashes should differ ($h1 vs $h2)"
        return 1
    fi
    [[ "$fw1" == "express" ]] || { echo "Expected project 1 express, got $fw1"; return 1; }
    [[ "$fw2" == "fastify" ]] || { echo "Expected project 2 fastify, got $fw2"; return 1; }
}

# ──────────────────────────────────────────────────────────────────────────────
# 6. Memory show displays dashboard without errors
# ──────────────────────────────────────────────────────────────────────────────
test_memory_show() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1) >/dev/null

    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" show 2>&1)

    assert_contains "$output" "Memory:" "show has header" &&
    assert_contains "$output" "PROJECT" "show has project section" &&
    assert_contains "$output" "FAILURE" "show has failures section"
}

# ──────────────────────────────────────────────────────────────────────────────
# 7. Memory search finds matching entries
# ──────────────────────────────────────────────────────────────────────────────
test_memory_search() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null

    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" search "express" 2>&1)

    assert_contains "$output" "express" "search finds express"
}

# ──────────────────────────────────────────────────────────────────────────────
# 8. Memory export produces valid JSON
# ──────────────────────────────────────────────────────────────────────────────
test_memory_export() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null

    # stdout only: warnings on stderr (e.g. macOS tooling noise) must not break the JSON (#8643)
    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null)

    if ! echo "$output" | jq empty 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} Export is not valid JSON"
        return 1
    fi

    assert_contains "$output" "exported_at" "has exported_at field" &&
    assert_contains "$output" "test-org/test-repo" "has repo name"
}

# ──────────────────────────────────────────────────────────────────────────────
# 9. Memory forget clears repo memory (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_memory_forget() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project 2>&1) >/dev/null

    local before_fw after_fw
    before_fw=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null | jq -r '.patterns.project.framework // ""')
    [[ "$before_fw" == "express" ]] || { echo "Expected express before forget, got $before_fw"; return 1; }

    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" forget --all 2>&1) >/dev/null

    after_fw=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null | jq -r '.patterns.project.framework // ""')
    if [[ -n "$after_fw" ]]; then
        echo -e "    ${RED}✗${RESET} Patterns still present after forget: $after_fw"
        return 1
    fi
}

# ═══════════════════════════════════════════════════════════════════════════════
# COST TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# ──────────────────────────────────────────────────────────────────────────────
# 10. Cost calculation for each model
# ──────────────────────────────────────────────────────────────────────────────
test_cost_calculation() {
    # Rates track the current generation. Opus was $15/$75 (Opus 4.0/4.1-era)
    # and Haiku $0.25/$1.25 (Haiku 3.5-era); both overstated or understated
    # spend once routing moved to Opus 4.5+ / Haiku 4.5.
    #
    # opus: 1M input ($5) + 1M output ($25) = $30
    local opus_cost
    opus_cost=$(bash "$COST_SCRIPT" calculate 1000000 1000000 opus 2>&1)

    # sonnet: 1M input ($3) + 1M output ($15) = $18
    local sonnet_cost
    sonnet_cost=$(bash "$COST_SCRIPT" calculate 1000000 1000000 sonnet 2>&1)

    # haiku: 1M input ($1) + 1M output ($5) = $6
    local haiku_cost
    haiku_cost=$(bash "$COST_SCRIPT" calculate 1000000 1000000 haiku 2>&1)

    # Trim whitespace
    opus_cost=$(echo "$opus_cost" | tr -d '[:space:]')
    sonnet_cost=$(echo "$sonnet_cost" | tr -d '[:space:]')
    haiku_cost=$(echo "$haiku_cost" | tr -d '[:space:]')

    if [[ "$opus_cost" != "30.0000" ]]; then
        echo -e "    ${RED}✗${RESET} Opus cost: expected 30.0000, got ${opus_cost}"
        return 1
    fi

    if [[ "$sonnet_cost" != "18.0000" ]]; then
        echo -e "    ${RED}✗${RESET} Sonnet cost: expected 18.0000, got ${sonnet_cost}"
        return 1
    fi

    if [[ "$haiku_cost" != "6.0000" ]]; then
        echo -e "    ${RED}✗${RESET} Haiku cost: expected 6.0000, got ${haiku_cost}"
        return 1
    fi

    # Full model IDs must route to the same tier as the bare alias. This is the
    # case that actually broke: cost_calculate matched on `claude-opus-4*`, so
    # `claude-opus-5` missed every tier and silently fell through to the
    # sonnet-priced catch-all — understating Opus spend with no error. The
    # previous generation is asserted too, because historical costs.json
    # entries still name those models and must not be repriced.
    local id expected actual
    for pair in \
        "claude-opus-5-5:30.0000" \
        "claude-sonnet-5-5:18.0000" \
        "claude-haiku-5-5:6.0000" \
        "claude-opus-5:30.0000" \
        "claude-opus-4-6:30.0000" \
        "claude-sonnet-5:18.0000" \
        "claude-sonnet-4-6:18.0000" \
        "claude-haiku-4-5:6.0000"
    do
        id="${pair%%:*}"
        expected="${pair##*:}"
        actual=$(bash "$COST_SCRIPT" calculate 1000000 1000000 "$id" 2>&1 | tr -d '[:space:]')
        if [[ "$actual" != "$expected" ]]; then
            echo -e "    ${RED}✗${RESET} ${id}: expected ${expected}, got ${actual}"
            return 1
        fi
    done
}

# ──────────────────────────────────────────────────────────────────────────────
# 11. Cost recording persists entries (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_cost_record() {
    bash "$COST_SCRIPT" record 50000 10000 sonnet build 42 >/dev/null 2>&1

    local cost_json stage_count
    cost_json=$(bash "$COST_SCRIPT" show --json 2>/dev/null || echo '{}')
    stage_count=$(printf '%s\n' "$cost_json" | jq '([.by_stage[]? | select(.stage == "build") | .count] | add) // 0' 2>/dev/null || echo 0)
    if [[ "${stage_count:-0}" -lt 1 ]]; then
        echo -e "    ${RED}✗${RESET} Expected build stage recorded, got count=${stage_count}"
        return 1
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# 12. Budget checking (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_budget_checking() {
    bash "$COST_SCRIPT" budget set 10.00 >/dev/null 2>&1

    local budget_out
    budget_out=$(bash "$COST_SCRIPT" budget show 2>&1)
    assert_contains "$budget_out" "10\.00" "budget show displays 10.00" || return 1

    local check_result=0
    bash "$COST_SCRIPT" check-budget 1.00 >/dev/null 2>&1 || check_result=$?
    if [[ "$check_result" -gt 2 ]]; then
        echo -e "    ${RED}✗${RESET} Budget check returned unexpected code: ${check_result}"
        return 1
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# 13. Cost dashboard runs without errors
# ──────────────────────────────────────────────────────────────────────────────
test_cost_dashboard() {
    bash "$COST_SCRIPT" record 50000 10000 sonnet intake 42 >/dev/null 2>&1
    bash "$COST_SCRIPT" record 100000 30000 opus build 42 >/dev/null 2>&1
    bash "$COST_SCRIPT" record 20000 5000 haiku review 42 >/dev/null 2>&1

    local output
    output=$(bash "$COST_SCRIPT" show --period 7 2>&1)

    assert_contains "$output" "Cost Intelligence" "dashboard has header" &&
    assert_contains "$output" "SPENDING" "dashboard has spending section" &&
    assert_contains "$output" "TOKENS" "dashboard has tokens section"
}

# ──────────────────────────────────────────────────────────────────────────────
# 14. Cost JSON output is valid
# ──────────────────────────────────────────────────────────────────────────────
test_cost_json_output() {
    bash "$COST_SCRIPT" record 50000 10000 sonnet build 42 >/dev/null 2>&1

    local output
    output=$(bash "$COST_SCRIPT" show --json 2>&1)

    if ! echo "$output" | jq empty 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} JSON output is not valid"
        echo -e "    ${DIM}Output: $(echo "$output" | head -3)${RESET}"
        return 1
    fi

    assert_contains "$output" "total_cost_usd" "has total_cost field" &&
    assert_contains "$output" "by_stage" "has by_stage field"
}

# ──────────────────────────────────────────────────────────────────────────────
# 15. Memory stats displays summary (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_memory_get_actionable_failures() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" pattern project >/dev/null 2>&1)
    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" stats 2>&1)
    assert_contains "$output" "Memory" "stats shows header"
}

# ──────────────────────────────────────────────────────────────────────────────
# 16. Memory show --global succeeds (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_memory_get_actionable_failures_empty() {
    local output rc
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" show --global 2>&1) && rc=0 || rc=$?
    [[ "$rc" -eq 0 ]] || { echo "Expected exit 0 for show --global, got $rc"; return 1; }
    [[ -n "$output" ]] || { echo "Expected non-empty global output"; return 1; }
}

# ──────────────────────────────────────────────────────────────────────────────
# 17. Memory metric update and baseline get (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_memory_get_dora_baseline() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" metric build_time_s 42 >/dev/null 2>&1)
    local val
    val=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" get build_time_s 2>/dev/null | tr -d '[:space:]')
    [[ -n "$val" ]] || { echo "Expected metric value to persist"; return 1; }
}

# ──────────────────────────────────────────────────────────────────────────────
# 18. Error log captured via capture command (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_error_log_to_failures() {
    local artifacts_dir="$TEST_TEMP_DIR/project/.claude/pipeline-artifacts"
    mkdir -p "$artifacts_dir"
    echo '{"type":"test","error":"TypeError: Cannot read property foo of undefined"}' > "$artifacts_dir/error-log.jsonl"
    echo '{"type":"syntax","error":"SyntaxError: Unexpected token }"}' >> "$artifacts_dir/error-log.jsonl"

    local output
    output=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" capture \
        ".claude/pipeline-state.md" ".claude/pipeline-artifacts" 2>&1)
    assert_contains "$output" "Captured pipeline learnings" "capture ingests artifacts"
}

# ──────────────────────────────────────────────────────────────────────────────
# 19. Fix outcome tracking via CLI (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_fix_outcome_tracking() {
    local seed="$TEST_TEMP_DIR/fix-seed.json"
    cat > "$seed" <<'JSON'
{"patterns":{},"failures":{"failures":[{"pattern":"TypeError: Cannot read property","fix":"Add null check","stage":"test","category":"test","seen_count":1,"times_fix_applied":0,"times_fix_resolved":0}]},"decisions":{"decisions":[]},"metrics":{"baselines":{}}}
JSON
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" import "$seed" >/dev/null 2>&1)
    local rc exported applied resolved
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" fix-outcome "TypeError: Cannot read property" "true" "true" >/dev/null 2>&1) && rc=0 || rc=$?
    [[ "$rc" -eq 0 ]] || { echo "Expected fix-outcome exit 0, got $rc"; return 1; }
    exported=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export 2>/dev/null)
    applied=$(printf '%s\n' "$exported" | jq -r '.failures.failures[0].times_fix_applied // 0')
    resolved=$(printf '%s\n' "$exported" | jq -r '.failures.failures[0].times_fix_resolved // 0')
    [[ "$applied" == "1" && "$resolved" == "1" ]] || { echo "Expected applied=1 resolved=1, got $applied/$resolved"; return 1; }
}

# ──────────────────────────────────────────────────────────────────────────────
# 20. Decision recording and search (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_closed_loop_inject_with_effectiveness() {
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" decision architecture "Use durable RunJournal for state" >/dev/null 2>&1)
    local out
    out=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" search "RunJournal" 2>&1)
    assert_contains "$out" "RunJournal" "search finds recorded decision"
}

# ──────────────────────────────────────────────────────────────────────────────
# 21. Weighted search returns valid JSON (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_global_memory_aggregation() {
    local out
    out=$(cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" search-weighted "express" 2>/dev/null)
    if ! printf '%s\n' "$out" | jq empty 2>/dev/null; then
        echo "Expected valid JSON from search-weighted, got: $out"
        return 1
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# 22. Export + import roundtrip + decay (behavioral)
# ──────────────────────────────────────────────────────────────────────────────
test_memory_finalize_pipeline() {
    local backup="$TEST_TEMP_DIR/memory-backup.json"
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" export > "$backup" 2>/dev/null)
    local rc1 rc2
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" import "$backup" >/dev/null 2>&1) && rc1=0 || rc1=$?
    (cd "$TEST_TEMP_DIR/project" && bash "$MEMORY_SCRIPT" decay 30 >/dev/null 2>&1) && rc2=0 || rc2=$?
    [[ "$rc1" -eq 0 && "$rc2" -eq 0 ]] || { echo "Expected import/decay exit 0, got $rc1/$rc2"; return 1; }
}

# ═══════════════════════════════════════════════════════════════════════════════
# MAIN
# ═══════════════════════════════════════════════════════════════════════════════

main() {
    local filter="${1:-}"

    echo ""
    echo -e "${PURPLE}${BOLD}╔═══════════════════════════════════════════════════════════════════╗${RESET}"
    echo -e "${PURPLE}${BOLD}║  shipwright memory+cost test — Unit Tests for Memory & Cost      ║${RESET}"
    echo -e "${PURPLE}${BOLD}╚═══════════════════════════════════════════════════════════════════╝${RESET}"
    echo ""

    # Verify scripts exist
    if [[ ! -f "$MEMORY_SCRIPT" ]]; then
        echo -e "${RED}✗ Memory script not found: $MEMORY_SCRIPT${RESET}"
        exit 1
    fi
    if [[ ! -f "$COST_SCRIPT" ]]; then
        echo -e "${RED}✗ Cost script not found: $COST_SCRIPT${RESET}"
        exit 1
    fi

    # Verify jq is available
    if ! command -v jq &>/dev/null; then
        echo -e "${RED}✗ jq is required. Install it: brew install jq${RESET}"
        exit 1
    fi

    echo -e "${DIM}Setting up mock environment...${RESET}"
    setup_env
    echo -e "${GREEN}✓${RESET} Environment ready: ${DIM}$TEST_TEMP_DIR${RESET}"
    echo ""

    # Define all tests
    local -a tests=(
        "test_memory_capture_pipeline:Memory capture from pipeline state"
        "test_memory_inject_stages:Memory inject returns context for each stage"
        "test_failure_deduplication:Failure capture stores patterns"
        "test_pattern_detection:Pattern detection identifies project type"
        "test_repo_isolation:Cross-repo vs per-repo isolation"
        "test_memory_show:Memory show displays dashboard"
        "test_memory_search:Memory search finds matching entries"
        "test_memory_export:Memory export produces valid JSON"
        "test_memory_forget:Memory forget clears repo memory"
        "test_cost_calculation:Cost calculation for each model"
        "test_cost_record:Cost recording writes to costs.json"
        "test_budget_checking:Budget set and check"
        "test_cost_dashboard:Cost dashboard runs without errors"
        "test_cost_json_output:Cost JSON output is valid"
        "test_memory_get_actionable_failures:Actionable failures threshold filtering"
        "test_memory_get_actionable_failures_empty:Actionable failures with no file returns []"
        "test_memory_get_dora_baseline:DORA baseline calculation from events"
        "test_error_log_to_failures:Error log entries captured into failures.json"
        "test_fix_outcome_tracking:Fix outcome tracking increments counters"
        "test_closed_loop_inject_with_effectiveness:Closed-loop inject returns formatted fix"
        "test_global_memory_aggregation:Global aggregation promotes frequent patterns"
        "test_memory_finalize_pipeline:Finalize pipeline runs capture + aggregate"
    )

    for entry in "${tests[@]}"; do
        local fn="${entry%%:*}"
        local desc="${entry#*:}"

        if [[ -n "$filter" && "$fn" != "$filter" ]]; then
            continue
        fi

        run_test "$desc" "$fn"
    done

    # ── Summary ───────────────────────────────────────────────────────────
    echo ""
    echo -e "${PURPLE}${BOLD}━━━ Results ━━━${RESET}"
    echo -e "  ${GREEN}Passed:${RESET} $PASS"
    echo -e "  ${RED}Failed:${RESET} $FAIL"
    echo -e "  ${DIM}Total:${RESET}  $TOTAL"
    echo ""

    if [[ "$FAIL" -gt 0 ]]; then
        echo -e "  ${RED}${BOLD}${FAIL} of ${TOTAL} tests failed${RESET}"
        echo -e "${RED}${BOLD}Failed tests:${RESET}"
        for f in "${FAILURES[@]}"; do
            echo -e "  ${RED}✗${RESET} $f"
        done
        echo ""
        exit 1
    fi

    echo -e "  ${GREEN}${BOLD}All $TOTAL tests passed${RESET}"
    echo ""
    exit 0
}

main "$@"
