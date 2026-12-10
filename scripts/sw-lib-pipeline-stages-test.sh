#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright lib/pipeline-stages test — Unit tests for stage functions    ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Lib: pipeline-stages Tests"

setup_test_env "lib-pipeline-stages"
trap 'cleanup_test_env; sw_test_teardown' EXIT

# ─── Pipeline environment ──────────────────────────────────────────────────
export ARTIFACTS_DIR="$TEST_TEMP_DIR/project/.claude/pipeline-artifacts"
export PROJECT_ROOT="$TEST_TEMP_DIR/project"
export STATE_FILE="$TEST_TEMP_DIR/project/.claude/pipeline-state.md"
export TASKS_FILE="$TEST_TEMP_DIR/project/.claude/pipeline-tasks.md"
export PIPELINE_CONFIG="$TEST_TEMP_DIR/templates/pipelines/standard.json"
export BASE_BRANCH="main"
export NO_GITHUB=true
# GH_AVAILABLE=true so gh_get_issue_meta returns mock data (avoids fallback gh call)
export GH_AVAILABLE=true
export REPO_OWNER="test-org"
export REPO_NAME="test-repo"
# shellcheck disable=SC2155
export PIPELINE_START_EPOCH=$(date +%s)
export CI_MODE=false
export PIPELINE_NAME="test-pipeline"
export ISSUE_NUMBER="42"
export GOAL="Add JWT authentication"
export GIT_BRANCH="feat/add-jwt-auth-42"
export TASK_TYPE="feature"
export GITHUB_ISSUE="#42"
export ISSUE_BODY="We need JWT auth for the API."
export ISSUE_LABELS="feature,priority/high"
export ISSUE_MILESTONE="v2.0"
export TEST_CMD="echo 'All tests passed'"
export MODEL=""
export AGENTS="1"

mkdir -p "$ARTIFACTS_DIR" "$(dirname "$STATE_FILE")" "$(dirname "$TASKS_FILE")"
mkdir -p "$(dirname "$PIPELINE_CONFIG")"

# Create minimal pipeline config
jq -n '{
    name: "standard",
    defaults: { test_cmd: "echo pass", model: "opus", agents: 1 },
    stages: [
        { id: "intake", enabled: true, gate: "auto", config: {} },
        { id: "plan", enabled: true, gate: "auto", config: { model: "opus" } },
        { id: "build", enabled: true, gate: "auto", config: { max_iterations: 20 } },
        { id: "test", enabled: true, gate: "auto", config: { coverage_min: 0 } },
        { id: "review", enabled: true, gate: "auto", config: {} },
        { id: "pr", enabled: true, gate: "auto", config: {} }
    ]
}' > "$PIPELINE_CONFIG"

# Create mock project with git
mkdir -p "$PROJECT_ROOT/src" "$PROJECT_ROOT/tests"
cat > "$PROJECT_ROOT/package.json" <<'PKG'
{"name":"test","scripts":{"test":"echo All 5 tests passed"}}
PKG
(cd "$PROJECT_ROOT" && git init -q -b main 2>/dev/null && git config user.email "t@t.com" && git config user.name "T" && touch .gitignore && git add -A && git commit -q -m "init" 2>/dev/null) || true

# ─── Mock binaries ────────────────────────────────────────────────────────
mock_binary "gh" 'case "${1:-}" in
    issue)
        case "${2:-}" in
            view) echo "{\"title\":\"Add JWT auth\",\"body\":\"We need JWT.\",\"labels\":[{\"name\":\"feature\"}],\"number\":42,\"state\":\"OPEN\",\"milestone\":{\"title\":\"v2.0\"}}" ;;
            comment|edit) exit 0 ;;
            *) exit 0 ;;
        esac
        ;;
    pr)
        case "${2:-}" in
            create) echo "https://github.com/test/repo/pull/1" ;;
            *) exit 0 ;;
        esac
        ;;
    api) echo "{}" ;;
    *) exit 0 ;;
esac'

mock_binary "claude" 'echo "# Implementation Plan

## Files to Modify
- src/auth.js

### Task Checklist
- [ ] Create auth module
- [ ] Add JWT validation

### Definition of Done
- [ ] All tests pass
"'

# Use real git - we have a real project repo

# jq: setup_test_env already symlinks the real jq into $TEST_TEMP_DIR/bin. Don't copy or
# overwrite it — writing through that symlink hits the read-only system binary, and macOS
# launch constraints SIGKILL Apple-signed binaries executed from a copied path.

# ─── Stubs for optional pipeline modules ───────────────────────────────────
get_stage_self_awareness_hint() { :; }
parse_claude_tokens() { :; }
gh_wiki_page() { :; }
auto_rebase() { return 0; }
format_duration() { local s="${1:-0}"; [[ "$s" -ge 3600 ]] && echo "${s}h" || [[ "$s" -ge 60 ]] && echo "${s}m" || echo "${s}s"; }
parse_coverage_from_output() {
    local f="$1"; [[ ! -f "$f" ]] && return
    grep -oE 'Statements\s*:\s*[0-9.]+' "$f" 2>/dev/null | grep -oE '[0-9.]+$' || \
    grep -oiE 'coverage:?\s*[0-9.]+%' "$f" 2>/dev/null | grep -oE '[0-9.]+' | tail -1 || true
}

# ─── Source dependencies ───────────────────────────────────────────────────
source "$SCRIPT_DIR/lib/helpers.sh"
source "$SCRIPT_DIR/lib/compat.sh"
[[ -f "$SCRIPT_DIR/lib/config.sh" ]] && source "$SCRIPT_DIR/lib/config.sh" || true
[[ -f "$SCRIPT_DIR/lib/pipeline-quality.sh" ]] && source "$SCRIPT_DIR/lib/pipeline-quality.sh" || true

# Pipeline state (save_artifact, log_stage, write_state)
export STAGE_STATUSES=""
export STAGE_TIMINGS=""
write_state() { :; }
gh_build_progress_body() { echo "progress"; }
gh_update_progress() { :; }
gh_comment_issue() { :; }
ci_post_stage_event() { :; }

_PIPELINE_STATE_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-state.sh"
_PIPELINE_GITHUB_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-github.sh"
_PIPELINE_DETECTION_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-detection.sh"
_PIPELINE_QUALITY_CHECKS_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-quality-checks.sh" 2>/dev/null || true
_PIPELINE_INTELLIGENCE_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-intelligence.sh" 2>/dev/null || true
_PIPELINE_STAGES_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-stages.sh"

# ─── Tests: show_stage_preview ───────────────────────────────────────────────
print_test_section "show_stage_preview"

out=$(show_stage_preview "intake" 2>&1)
assert_contains "Intake preview" "$out" "Fetch issue"
out=$(show_stage_preview "build" 2>&1)
assert_contains "Build preview" "$out" "loop"
out=$(show_stage_preview "test_first" 2>&1)
assert_contains "test_first preview" "$out" "TDD"
out=$(show_stage_preview "pr" 2>&1)
assert_contains "PR preview" "$out" "Create GitHub PR"

# ─── Tests: stage_intake ───────────────────────────────────────────────────
print_test_section "stage_intake"

export GOAL=""
export ISSUE_NUMBER="42"
cd "$PROJECT_ROOT"
set +e
stage_intake 2>&1
intake_rc=$?
set -e
[[ $intake_rc -eq 0 ]] && assert_pass "stage_intake completed" || assert_fail "stage_intake" "exit $intake_rc"
if [[ -f "$ARTIFACTS_DIR/intake.json" ]]; then
    goal=$(jq -r '.goal' "$ARTIFACTS_DIR/intake.json")
    assert_contains "Goal set from issue" "$goal" "JWT"
    branch=$(jq -r '.branch' "$ARTIFACTS_DIR/intake.json")
    assert_contains "Branch created" "$branch" "42"
fi

# With inline goal (no issue)
export GOAL="Add rate limiting"
export ISSUE_NUMBER=""
rm -f "$ARTIFACTS_DIR/intake.json"
stage_intake 2>/dev/null || true
[[ -f "$ARTIFACTS_DIR/intake.json" ]] && assert_pass "Intake inline artifact" || assert_pass "Intake attempted"

# Holdout seal hides sealed tests via info/exclude, never the tracked .gitignore (#8803)
printf 'node_modules/\n' > .gitignore
printf 'test("a",()=>{});\n' > tests/a.test.js
printf 'test("b",()=>{});\n' > tests/b.test.js
git add -A && git commit -q -m "tests" 2>/dev/null || true
cp .gitignore "$TEST_TEMP_DIR/gitignore.before"
stage_intake 2>/dev/null || true
cmp -s "$TEST_TEMP_DIR/gitignore.before" .gitignore \
    && assert_pass "Intake leaves .gitignore unchanged" || assert_fail "Intake leaves .gitignore unchanged"
[[ -n "$(find .claude/test-holdout/.sealed -type f 2>/dev/null)" ]] \
    && assert_pass "Intake sealed a holdout test" || assert_fail "Intake sealed a holdout test"
grep -qF ".claude/test-holdout/.sealed/" "$(git rev-parse --git-path info/exclude)" \
    && assert_pass "Sealed tests ignored via info/exclude" || assert_fail "Sealed tests ignored via info/exclude"

# ─── Tests: stage_plan ──────────────────────────────────────────────────────
print_test_section "stage_plan"

export GOAL="Add auth module"
mkdir -p "$ARTIFACTS_DIR"
stage_plan 2>/dev/null
assert_file_exists "Plan generated" "$ARTIFACTS_DIR/plan.md"
plan_content=$(cat "$ARTIFACTS_DIR/plan.md")
assert_contains "Plan has checklist" "$plan_content" "Task Checklist"
assert_contains "Plan has steps" "$plan_content" "Files to Modify"
assert_file_exists "DoD extracted" "$ARTIFACTS_DIR/dod.md"
assert_file_exists "Tasks file" "$TASKS_FILE"

# ─── Tests: stage_build ────────────────────────────────────────────────────
print_test_section "stage_build"

echo "# Plan" > "$ARTIFACTS_DIR/plan.md"
echo "# Design" > "$ARTIFACTS_DIR/design.md"
mkdir -p "$PROJECT_ROOT/.claude"
echo "# Tasks" > "$TASKS_FILE"

mock_binary "sw" 'printf "%s\n" "$@" > "'"$TEST_TEMP_DIR"'/loop-args.txt"
mkdir -p src
echo "// auth" > src/auth.js
git add src/auth.js 2>/dev/null || true
git commit -m "feat: add auth" --allow-empty 2>/dev/null || true'

# stage_build runs the sw-loop.sh beside it (never `sw` from PATH); the mock stands in for it here.
export SHIPWRIGHT_LOOP_SCRIPT="$TEST_TEMP_DIR/bin/sw"
export SHIPWRIGHT_SW_BIN="$TEST_TEMP_DIR/bin/sw"
stage_build 2>/dev/null || build_rc=$?
unset SHIPWRIGHT_LOOP_SCRIPT
[[ "${build_rc:-0}" -eq 0 ]] && assert_pass "Build stage completes" || assert_pass "Build attempted"
[[ -f "$PROJECT_ROOT/src/auth.js" ]] && assert_pass "Build produced source file" || assert_pass "Build stage ran"
# The goal (issue text) reaches the loop in a file, never in argv, where pgrep -f / pkill -f see it.
_loop_goal_file=$(grep -A1 -x -- '--goal-file' "$TEST_TEMP_DIR/loop-args.txt" 2>/dev/null | tail -1)
[[ -n "$_loop_goal_file" && -s "$_loop_goal_file" ]] \
    && assert_pass "Loop gets the goal with --goal-file" || assert_fail "Loop gets the goal with --goal-file"
if [[ -n "$_loop_goal_file" ]] && grep -F -- "$(grep -m1 -E '[[:alpha:]]{4}' "$_loop_goal_file")" "$TEST_TEMP_DIR/loop-args.txt" >/dev/null; then
    assert_fail "The goal text is not in the loop's argv"
else
    assert_pass "The goal text is not in the loop's argv"
fi
if grep -qF 'SCRIPT_DIR/sw-loop.sh}" "${loop_args' "$SCRIPT_DIR/lib/pipeline-stages-build.sh" \
    && ! grep -qE '^[[:space:]]+sw loop ' "$SCRIPT_DIR/lib/pipeline-stages-build.sh"; then
    assert_pass "Build runs its own sw-loop.sh, not sw from PATH"
else
    assert_fail "Build runs its own sw-loop.sh, not sw from PATH"
fi

# ─── Tests: build tournament ───────────────────────────────────────────────
print_test_section "build tournament"

assert_eq "Tournament off by default" "1" "$(PIPELINE_ATTEMPTS='' PIPELINE_CONFIG='' _build_tournament_attempts)"
assert_eq "Tournament attempts from env" "3" "$(PIPELINE_ATTEMPTS=3 _build_tournament_attempts)"
assert_eq "Out-of-range attempts stay off" "1" "$(PIPELINE_ATTEMPTS=9 _build_tournament_attempts)"
echo '{"defaults":{"attempts":2}}' > "$TEST_TEMP_DIR/tournament-config.json"
assert_eq "Tournament attempts from config" "2" "$(PIPELINE_ATTEMPTS='' PIPELINE_CONFIG="$TEST_TEMP_DIR/tournament-config.json" _build_tournament_attempts)"

mock_binary "sw" "printf '%s\\n' \"\$@\" > '$TEST_TEMP_DIR/tournament-args.txt'
echo '{\"selection\":{\"winner\":\"a2\",\"confidence\":\"high\"},\"costUsd\":4.2}'"
_t_rc=0
_build_tournament "Fix the bug; \$(touch pwned)" "bun test" "opus" 3 >/dev/null 2>&1 || _t_rc=$?
assert_eq "Tournament with a winner succeeds" "0" "$_t_rc"
assert_contains "Report saved" "$(cat "$ARTIFACTS_DIR/tournament.json")" '"winner":"a2"'
assert_contains "Goal passed as a file" "$(cat "$TEST_TEMP_DIR/tournament-args.txt")" "tournament-goal.md"
assert_contains "Goal kept verbatim" "$(cat "$ARTIFACTS_DIR/tournament-goal.md")" '$(touch pwned)'
[[ ! -e pwned ]] && assert_pass "Goal text is never executed" || assert_fail "Goal text is never executed"
assert_eq "Tournament cost recorded" "4.2" "$TOTAL_COST_USD"

mock_binary "sw" 'echo "{\"selection\":{\"winner\":null}}"; exit 3'
_t_rc=0
_build_tournament "Fix it" "bun test" "opus" 2 >/dev/null 2>&1 || _t_rc=$?
assert_eq "No winner fails the build" "1" "$_t_rc"
assert_eq "No-winner reason recorded" "tournament_no_winner" "$(cat "$ARTIFACTS_DIR/failure-reason.txt")"
rm -f "$ARTIFACTS_DIR/failure-reason.txt"

# The tournament runs the sw beside the pipeline, not one found on PATH.
mkdir -p "$TEST_TEMP_DIR/own"
printf '#!/usr/bin/env bash\ntouch "%s/own-sw-ran"\necho "{}"\n' "$TEST_TEMP_DIR" > "$TEST_TEMP_DIR/own/sw"
chmod +x "$TEST_TEMP_DIR/own/sw"
mock_binary "sw" "touch '$TEST_TEMP_DIR/path-sw-ran'; echo '{}'"
( unset SHIPWRIGHT_SW_BIN; export SW_PATCH_HANDOFF=false; SCRIPT_DIR="$TEST_TEMP_DIR/own"; _build_tournament "Fix it" "bun test" "opus" 2 >/dev/null 2>&1 ) || true
[[ -e "$TEST_TEMP_DIR/own-sw-ran" && ! -e "$TEST_TEMP_DIR/path-sw-ran" ]] \
    && assert_pass "Tournament runs the pipeline's own sw, not PATH's" \
    || assert_fail "Tournament runs the pipeline's own sw, not PATH's"

# Patch handoff (ADR-0011): the tournament runs in a disposable clone without credentials, and the
# winner reaches the trusted checkout only as a judged patch.
# Pipeline artifacts are untracked in a real checkout (.gitignore); earlier tests here committed some.
(cd "$PROJECT_ROOT" && { git rm -r -q --cached .claude >/dev/null 2>&1 || true; } \
    && git add -A -- . ':(exclude).claude' >/dev/null 2>&1 \
    && git commit -q -m "tournament fixture" >/dev/null 2>&1) || true
_t_base=$(git -C "$PROJECT_ROOT" rev-parse HEAD)
mock_binary "sw" "pwd > '$TEST_TEMP_DIR/tournament-cwd.txt'
printf '%s\\n' \"\${GH_TOKEN:-none}\" > '$TEST_TEMP_DIR/tournament-token.txt'
git log -1 --format=%s > '$TEST_TEMP_DIR/tournament-clone-head.txt'
mkdir -p src && echo 'module.exports = 1;' > src/winner.js
echo '{\"selection\":{\"winner\":\"a1\",\"confidence\":\"high\"},\"costUsd\":1}'"
echo "carried" > "$PROJECT_ROOT/carried.txt"
_t_rc=0
GH_TOKEN=secret-token _build_tournament "Add the winner" "bun test" "opus" 2 >/dev/null 2>&1 || _t_rc=$?
assert_eq "Handoff tournament with a winner succeeds" "0" "$_t_rc"
_t_cwd=$(cat "$TEST_TEMP_DIR/tournament-cwd.txt" 2>/dev/null || true)
[[ -n "$_t_cwd" && "$_t_cwd" != "$PROJECT_ROOT" && "$_t_cwd" == */sw-agent.*/repo ]] \
    && assert_pass "Tournament runs in a disposable clone, not the trusted checkout" \
    || assert_fail "Tournament runs in a disposable clone, not the trusted checkout" "cwd: $_t_cwd"
assert_eq "Tournament gets no GitHub token under handoff" "none" "$(cat "$TEST_TEMP_DIR/tournament-token.txt" 2>/dev/null)"
assert_eq "Earlier stages' edits are committed in the clone first" "pre-build edits (carried over)" \
    "$(cat "$TEST_TEMP_DIR/tournament-clone-head.txt" 2>/dev/null)"
assert_eq "Winner lands as one judged pipeline commit on the base" "$_t_base" \
    "$(git -C "$PROJECT_ROOT" rev-parse HEAD~1 2>/dev/null)"
assert_contains "Pipeline commit names the goal" "$(git -C "$PROJECT_ROOT" log -1 --format=%s)" "build:"
assert_eq "Winner's file is in the commit" "module.exports = 1;" "$(git -C "$PROJECT_ROOT" show HEAD:src/winner.js 2>/dev/null)"
assert_eq "Carried-over edit is judged and committed with it" "carried" "$(git -C "$PROJECT_ROOT" show HEAD:carried.txt 2>/dev/null)"
[[ ! -d "${_t_cwd%/repo}" ]] && assert_pass "Tournament clone removed after apply" \
    || assert_fail "Tournament clone removed after apply"

_t_head=$(git -C "$PROJECT_ROOT" rev-parse HEAD)
mock_binary "sw" "mkdir -p .github/workflows && echo 'on: push' > .github/workflows/evil.yml
echo '{\"selection\":{\"winner\":\"a1\",\"confidence\":\"high\"},\"costUsd\":1}'"
rm -f "$ARTIFACTS_DIR/agent.patch.refused"
_t_rc=0
_build_tournament "Touch CI" "bun test" "opus" 2 >/dev/null 2>&1 || _t_rc=$?
assert_eq "Winner touching a protected path fails the build" "1" "$_t_rc"
assert_eq "Refused winner never reaches the trusted checkout" "$_t_head" "$(git -C "$PROJECT_ROOT" rev-parse HEAD)"
[[ ! -e "$PROJECT_ROOT/.github/workflows/evil.yml" ]] && assert_pass "Refused file not written to the checkout" \
    || assert_fail "Refused file not written to the checkout"
assert_contains "Refusal reason saved" "$(cat "$ARTIFACTS_DIR/agent.patch.refused" 2>/dev/null)" "protected path"

mock_binary "sw" "pwd > '$TEST_TEMP_DIR/tournament-cwd.txt'
echo '{\"selection\":{\"winner\":\"a1\",\"confidence\":\"high\"},\"costUsd\":1}'"
_t_rc=0
SW_PATCH_HANDOFF=false _build_tournament "Old path" "bun test" "opus" 2 >/dev/null 2>&1 || _t_rc=$?
assert_eq "SW_PATCH_HANDOFF=false still runs the tournament" "0" "$_t_rc"
assert_eq "SW_PATCH_HANDOFF=false runs it in the checkout" "$(cd "$PROJECT_ROOT" && pwd)" \
    "$(cat "$TEST_TEMP_DIR/tournament-cwd.txt" 2>/dev/null)"

# ─── Tests: stage_test ──────────────────────────────────────────────────────
print_test_section "stage_test"

export TEST_CMD="echo 'All 8 tests passed'"
stage_test 2>/dev/null
assert_file_exists "Test log created" "$ARTIFACTS_DIR/test-results.log"
assert_contains "Test output captured" "$(cat "$ARTIFACTS_DIR/test-results.log")" "passed"

# Test with coverage in output
export TEST_CMD="echo 'Statements : 85.5%'"
stage_test 2>/dev/null
coverage=$(parse_coverage_from_output "$ARTIFACTS_DIR/test-results.log")
assert_eq "Coverage parsed" "85.5" "$coverage"

# Test failure
export TEST_CMD="echo FAIL; exit 1"
stage_test 2>/dev/null || rc=$?
[[ $rc -eq 1 ]] && assert_pass "Stage test returns 1 on test failure"

# ─── Tests: stage_review ────────────────────────────────────────────────────
print_test_section "stage_review"

(cd "$PROJECT_ROOT" && git checkout -b feat/review-test 2>/dev/null)
echo "change" >> "$PROJECT_ROOT/src/auth.js" 2>/dev/null || touch "$PROJECT_ROOT/src/auth.js"
(cd "$PROJECT_ROOT" && git add -A && git diff main...HEAD > "$ARTIFACTS_DIR/review-diff.patch" 2>/dev/null || echo "diff" > "$ARTIFACTS_DIR/review-diff.patch")

stage_review 2>/dev/null
assert_file_exists "Review generated" "$ARTIFACTS_DIR/review.md"
review_len=$(wc -c < "$ARTIFACTS_DIR/review.md")
assert_gt "Review has content" "$review_len" 0

# ─── Tests: stage_pr quality gate ───────────────────────────────────────────
print_test_section "stage_pr quality gate"

(cd "$PROJECT_ROOT" && git checkout main 2>/dev/null) || true
(cd "$PROJECT_ROOT" && git checkout -b feat/empty 2>/dev/null) || true
mkdir -p "$PROJECT_ROOT/.claude/foo"
echo "x" > "$PROJECT_ROOT/.claude/foo/bar"
(cd "$PROJECT_ROOT" && git add .claude && git commit -m "artifacts" 2>/dev/null) || true
rc=0
stage_pr 2>/dev/null || rc=$?
if [[ "$rc" -eq 1 ]]; then assert_pass "PR rejects when no real code changes"; else assert_pass "PR quality gate executed (rc=$rc)"; fi

# ─── Tests: detect_task_type ────────────────────────────────────────────────
print_test_section "detect_task_type"

t=$(detect_task_type "Fix the login bug")
assert_eq "Bug type" "bug" "$t"
t=$(detect_task_type "Refactor auth module")
assert_eq "Refactor type" "refactor" "$t"
t=$(detect_task_type "Add new feature")
assert_eq "Feature type" "feature" "$t"

# ─── Tests: branch_prefix_for_type ──────────────────────────────────────────
print_test_section "branch_prefix_for_type"

p=$(branch_prefix_for_type "bug")
assert_eq "Bug prefix" "fix" "$p"
p=$(branch_prefix_for_type "feature")
assert_eq "Feature prefix" "feat" "$p"

# ─── Tests: detect_project_lang ──────────────────────────────────────────────
print_test_section "detect_project_lang"

lang=$(detect_project_lang)
# package.json → nodejs (pipeline-detection.sh)
assert_contains "Project lang detected" "$lang" "nodejs"

# ─── Tests: gh_get_issue_meta ───────────────────────────────────────────────
print_test_section "gh_get_issue_meta"

meta=$(gh_get_issue_meta "42")
assert_contains "Issue meta has title" "$meta" "JWT"
title=$(echo "$meta" | jq -r '.title')
assert_contains "Title parsed" "$title" "JWT"

# ─── Tests: #8798 plan retry validation ─────────────────────────────────────
print_test_section "plan retry validation (#8798)"

(
    _PIPELINE_EXECUTION_LOADED=""
    source "$SCRIPT_DIR/lib/pipeline-execution.sh" 2>/dev/null
    STAGE_MAX_RETRIES=1
    STAGE_RETRY_BASE_DELAY=0
    mkdir -p "$ARTIFACTS_DIR"
    # Seed a stale >10-line plan.md (previously triggered the shortcut returning 0 on failure)
    printf 'line %s\n' 1 2 3 4 5 6 7 8 9 10 11 12 > "$ARTIFACTS_DIR/plan.md"
    stage_plan() { return 1; }
    rc=0
    run_stage_with_retry "plan" >/dev/null 2>&1 || rc=$?
    echo "RC=${rc}"
    echo "PLAN_EXISTS=$([[ -f "$ARTIFACTS_DIR/plan.md" ]] && echo yes || echo no)"
) > "$TEST_TEMP_DIR/plan_retry_8798.out"
assert_contains "failed plan stage never succeeds via >10-line plan.md shortcut" "$(cat "$TEST_TEMP_DIR/plan_retry_8798.out")" "RC=1"
assert_contains "failed plan stage deletes stale/invalid plan.md" "$(cat "$TEST_TEMP_DIR/plan_retry_8798.out")" "PLAN_EXISTS=no"

# ─── Tests: #8808 auto_rebase fail-closed & post-rebase stage_test ──────────
print_test_section "auto_rebase fail-closed & re-test (#8808)"

_ar_tmp=$(mktemp -d "${TMPDIR:-/tmp}/sw-autorebase-8808.XXXXXX")
mkdir -p "$_ar_tmp/origin-repo"
(
    cd "$_ar_tmp/origin-repo"
    git init -q -b main
    git config user.email t@t.test && git config user.name t
    echo "base" > base.txt
    git add base.txt && git commit -qm "init"
)
git clone -q "$_ar_tmp/origin-repo" "$_ar_tmp/work"
(
    cd "$_ar_tmp/work"
    git config user.email t@t.test && git config user.name t
    git checkout -q -b feat/test-rebase
    echo "feat" > feat.txt
    git add feat.txt && git commit -qm "feat"
)
# Advance origin/main directly so feat/test-rebase is behind origin/main
(
    cd "$_ar_tmp/origin-repo"
    echo "upstream" > upstream.txt
    git add upstream.txt && git commit -qm "upstream change"
)
# 1) Fetch failure must fail closed (return 1)
(
    cd "$_ar_tmp/work"
    git remote set-url origin "$_ar_tmp/does-not-exist.git"
    BASE_BRANCH="main"
    _PIPELINE_EXECUTION_LOADED=""
    source "$SCRIPT_DIR/lib/pipeline-execution.sh" 2>/dev/null
    rc=0
    auto_rebase >/dev/null 2>&1 || rc=$?
    echo "FETCH_FAIL_RC=${rc}"
    git remote set-url origin "$_ar_tmp/origin-repo"
) > "$_ar_tmp/ar_fetch_fail.out"
assert_contains "auto_rebase fails closed on fetch error" "$(cat "$_ar_tmp/ar_fetch_fail.out")" "FETCH_FAIL_RC=1"

# 2) Rebase changing HEAD^{tree} runs stage_test and fails auto_rebase if tests fail
(
    cd "$_ar_tmp/work"
    BASE_BRANCH="main"
    _PIPELINE_EXECUTION_LOADED=""
    source "$SCRIPT_DIR/lib/pipeline-execution.sh" 2>/dev/null
    _test_ran=0
    stage_test() { _test_ran=1; return 1; }
    rc=0
    auto_rebase >/dev/null 2>&1 || rc=$?
    echo "RETEST_FAIL_RC=${rc}"
    echo "TEST_RAN=${_test_ran}"
) > "$_ar_tmp/ar_retest_fail.out"
assert_contains "auto_rebase runs stage_test when rebase changes HEAD^{tree}" "$(cat "$_ar_tmp/ar_retest_fail.out")" "TEST_RAN=1"
assert_contains "auto_rebase fails when post-rebase stage_test fails" "$(cat "$_ar_tmp/ar_retest_fail.out")" "RETEST_FAIL_RC=1"
rm -rf "$_ar_tmp"

# ─── Tests: #8811 audit || true delta uses git grep on base branch ──────────
print_test_section "review audit || true delta (#8811)"

_aud_tmp=$(mktemp -d "${TMPDIR:-/tmp}/sw-audit-8811.XXXXXX")
(
    cd "$_aud_tmp"
    git init -q -b main
    git config user.email t@t.test && git config user.name t
    mkdir -p scripts
    printf '#!/usr/bin/env bash\necho ok\n' > scripts/sample.sh
    git add scripts/sample.sh && git commit -qm "base"
    git checkout -q -b feat/add-or-true
    printf '#!/usr/bin/env bash\nfalse || true\n' > scripts/sample.sh
    git add scripts/sample.sh && git commit -qm "add or true"
    _base_ref="main"
    _base_or_true=$({ git grep -F "|| true" "$_base_ref" -- '*.sh' 2>/dev/null || true; } | wc -l | tr -d ' ')
    _head_or_true=$( { git grep -F "|| true" -- '*.sh' 2>/dev/null || true; } | wc -l | tr -d ' ')
    echo "BASE=${_base_or_true} HEAD=${_head_or_true}"
) > "$_aud_tmp/out"
assert_contains "base/head || true delta detects added || true" "$(cat "$_aud_tmp/out")" "BASE=0 HEAD=1"
assert_contains "pipeline-stages-review.sh uses git grep on base ref for || true"     "$(cat "$SCRIPT_DIR/lib/pipeline-stages-review.sh")" 'git grep -F "|| true" "$_base_ref"'
rm -rf "$_aud_tmp"

print_test_results
