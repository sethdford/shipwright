#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright intake checkout test — failed branch checkout fails intake   ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Lib: intake branch checkout failure"

setup_test_env "lib-intake-checkout"
trap 'cleanup_test_env; sw_test_teardown' EXIT

export ARTIFACTS_DIR="$TEST_TEMP_DIR/project/.claude/pipeline-artifacts"
export PROJECT_ROOT="$TEST_TEMP_DIR/project"
export STATE_FILE="$TEST_TEMP_DIR/project/.claude/pipeline-state.md"
export TASKS_FILE="$TEST_TEMP_DIR/project/.claude/pipeline-tasks.md"
export BASE_BRANCH="main"
export NO_GITHUB=true
export GH_AVAILABLE=true
export REPO_OWNER="test-org"
export REPO_NAME="test-repo"
# shellcheck disable=SC2155
export PIPELINE_START_EPOCH=$(date +%s)
export CI_MODE=false
export PIPELINE_NAME="test-pipeline"
export ISSUE_NUMBER=""
export GOAL="Add rate limiting"
export GIT_BRANCH=""
export TASK_TYPE="feature"
export GITHUB_ISSUE=""
export ISSUE_BODY=""
export ISSUE_LABELS=""
export ISSUE_MILESTONE=""
export TEST_CMD="echo pass"
export MODEL=""
export AGENTS="1"

mkdir -p "$ARTIFACTS_DIR" "$(dirname "$STATE_FILE")" "$PROJECT_ROOT/src"
cat > "$PROJECT_ROOT/package.json" <<'PKG'
{"name":"test","scripts":{"test":"echo ok"}}
PKG
(cd "$PROJECT_ROOT" && git init -q -b main && git config user.email "t@t.com" && git config user.name "T" \
    && touch .gitignore && git add -A && git commit -q -m init)

mock_binary "gh" 'exit 0'
mock_binary "claude" 'echo ""'

get_stage_self_awareness_hint() { :; }
parse_claude_tokens() { :; }
auto_rebase() { return 0; }
write_state() { :; }
gh_build_progress_body() { echo "progress"; }
gh_update_progress() { :; }
gh_comment_issue() { :; }
ci_post_stage_event() { :; }

source "$SCRIPT_DIR/lib/helpers.sh"
source "$SCRIPT_DIR/lib/compat.sh"
[[ -f "$SCRIPT_DIR/lib/config.sh" ]] && source "$SCRIPT_DIR/lib/config.sh" || true
export STAGE_STATUSES=""
export STAGE_TIMINGS=""
_PIPELINE_STATE_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-state.sh"
_PIPELINE_GITHUB_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-github.sh"
_PIPELINE_DETECTION_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-detection.sh"
_PIPELINE_STAGES_LOADED=""
source "$SCRIPT_DIR/lib/pipeline-stages.sh"

cd "$PROJECT_ROOT"
head_of() { git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD; }

# ─── AC-1 / AC-2 / AC-3: simulated checkout failure (two distinct goals) ────
print_test_section "failed checkout fails intake"

for goal in "Checkout failure probe" "Another doomed goal"; do
    export GOAL="$goal"
    rm -f "$ARTIFACTS_DIR/intake.json"
    before=$(head_of)
    rc=0
    out=$(
        git() {
            if [[ "${1:-}" == "checkout" ]]; then
                echo "fatal: simulated checkout failure" >&2
                return 128
            fi
            command git "$@"
        }
        stage_intake 2>&1
    ) || rc=$?
    if [[ $rc -ne 0 ]]; then
        assert_pass "AC-1: intake returns non-zero when checkout fails ($goal)"
    else
        assert_fail "AC-1: intake returns non-zero when checkout fails ($goal)" "exit 0"
    fi
    assert_contains "AC-2: error names checkout failure ($goal)" "$out" "Cannot check out branch"
    assert_contains "AC-2: error carries git's reason ($goal)" "$out" "simulated checkout failure"
    if [[ ! -f "$ARTIFACTS_DIR/intake.json" ]]; then
        assert_pass "AC-3: no intake.json recorded after failed checkout ($goal)"
    else
        assert_fail "AC-3: no intake.json recorded after failed checkout ($goal)" "intake.json exists"
    fi
    assert_eq "AC-3: HEAD unchanged ($goal)" "$before" "$(head_of)"
done

# ─── AC-1: real git failure — branch checked out in another worktree ────────
print_test_section "branch held by another worktree"

export GOAL="Worktree clash"
rm -f "$ARTIFACTS_DIR/intake.json"
rc=0
stage_intake >/dev/null 2>&1 || rc=$?
clash_branch=$(jq -r '.branch' "$ARTIFACTS_DIR/intake.json" 2>/dev/null || echo "")
if [[ -n "$clash_branch" && "$clash_branch" != "null" ]]; then
    git checkout -q main
    git worktree add -q "$TEST_TEMP_DIR/other-wt" "$clash_branch"
    rm -f "$ARTIFACTS_DIR/intake.json"
    rc=0
    out=$(stage_intake 2>&1) || rc=$?
    if [[ $rc -ne 0 ]]; then
        assert_pass "AC-1: intake fails when branch is held by another worktree"
    else
        assert_fail "AC-1: intake fails when branch is held by another worktree" "exit 0"
    fi
    assert_eq "AC-3: stays on base branch, not the clashing branch" "main" "$(head_of)"
    if [[ ! -f "$ARTIFACTS_DIR/intake.json" ]]; then
        assert_pass "AC-3: no intake.json for worktree clash"
    else
        assert_fail "AC-3: no intake.json for worktree clash" "intake.json exists"
    fi
    git worktree remove --force "$TEST_TEMP_DIR/other-wt" || true
else
    assert_fail "AC-1: setup — first intake run recorded a branch" "no intake.json (rc=$rc)"
fi

# ─── AC-4: existing branch still checks out successfully ────────────────────
print_test_section "existing branch still works"

git checkout -q main
export GOAL="Reuse existing branch"
rm -f "$ARTIFACTS_DIR/intake.json"
rc=0
stage_intake >/dev/null 2>&1 || rc=$?
first_branch=$(jq -r '.branch' "$ARTIFACTS_DIR/intake.json" 2>/dev/null || echo "")
git checkout -q main
rm -f "$ARTIFACTS_DIR/intake.json"
rc=0
stage_intake >/dev/null 2>&1 || rc=$?
assert_eq "AC-4: rerun on existing branch succeeds" "0" "$rc"
assert_eq "AC-4: existing branch is checked out" "$first_branch" "$(head_of)"
assert_file_exists "AC-4: intake.json written on existing branch" "$ARTIFACTS_DIR/intake.json"

print_test_results
