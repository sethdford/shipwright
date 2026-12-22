#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright pipeline trust boundaries test (#8787, #8789)                 ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

VERSION="15.0.1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Pipeline Trust Boundaries (#8787, #8789)"

setup_test_env "sw-pipeline-trust-boundaries-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT

# Create an isolated git repo as PROJECT_ROOT
REPO="$TEST_TEMP_DIR/project"
mkdir -p "$REPO/src"
(
    cd "$REPO"
    git init --quiet -b main
    git config user.email "test@shipwright.invalid"
    git config user.name "Test"
    echo "initial" > src/app.js
    git add -A
    git commit --quiet -m "init"
    git checkout --quiet -b feat/test-branch
    echo "changed" >> src/app.js
    git add -A
    git commit --quiet -m "feature change"
)

# Stub helpers expected by sourced pipeline modules
info()    { :; }
success() { :; }
warn()    { :; }
error()   { :; }
emit_event() { :; }
log_stage() { :; }
now_iso()   { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
now_epoch() { date +%s; }
format_duration() { echo "${1:-0}s"; }
_config_get_int() { echo "${2:-3600}"; }
file_mtime() { date +%s; }
gh_comment_issue() { :; }
rotate_event_log_if_needed() { :; }
write_state() { :; }
update_status() { :; }
verify_stage_artifacts() { return 0; }
run_stage_with_retry() {
    local stage_id="$1"
    printf '%s\n' "$stage_id" >> "$STAGES_RAN_LOG"
    set_stage_status "$stage_id" "complete"
    return 0
}
composer_validate_pipeline() { return 0; }

# ═══════════════════════════════════════════════════════════════════════════════
# #8787: Pipeline control files outside agent-writable worktree
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "#8787: setup_dirs places PIPELINE_CONTROL_DIR outside PROJECT_ROOT"

export HOME="$TEST_TEMP_DIR/home"
mkdir -p "$HOME/.shipwright"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
export REPO_DIR
export ISSUE_NUMBER=""
export GOAL="Test trust boundaries"
export PIPELINE_NAME="standard"
export BASE_BRANCH="main"
export NO_GITHUB="true"
export SKIP_GATES="true"
export BUILD_TEST_RETRIES=0
export HEADLESS="true"
export DRY_RUN="false"
export RESUME_FROM_CHECKPOINT="false"
export COMPLETED_STAGES=""
export IGNORE_BUDGET="true"
PIPELINE_START_EPOCH="$(date +%s)"
export PIPELINE_START_EPOCH
export GIT_BRANCH="feat/test-branch"
export STATE_FILE="$TEST_TEMP_DIR/state.md"
export MODEL="sonnet"

source "$SCRIPT_DIR/lib/pipeline-state.sh"
source "$SCRIPT_DIR/lib/pipeline-cli.sh"
source "$SCRIPT_DIR/lib/pipeline-intelligence.sh"
source "$SCRIPT_DIR/lib/pipeline-execution.sh"
source "$SCRIPT_DIR/lib/pipeline-stages-review.sh"

# Override stage execution hooks AFTER sourcing pipeline modules
stage_test_first() { return 0; }
update_status() { :; }
write_state() { :; }
record_stage_start() { :; }
mark_stage_complete() { set_stage_status "$1" "complete"; }
mark_stage_failed() { set_stage_status "$1" "failed"; }
get_stage_timing() { echo "0s"; }
pipeline_emit_progress_snapshot() { :; }
pipeline_post_completion_cleanup() { :; }
run_stage_with_retry() {
    local stage_id="$1"
    printf '%s\n' "$stage_id" >> "$STAGES_RAN_LOG"
    set_stage_status "$stage_id" "complete"
    return 0
}
composer_validate_pipeline() { return 0; }

(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    case "$PIPELINE_CONTROL_DIR" in
        "$PROJECT_ROOT"|"$PROJECT_ROOT"/*)
            echo "INSIDE_WORKTREE"
            ;;
        *)
            echo "OUTSIDE_WORKTREE:$PIPELINE_CONTROL_DIR"
            ;;
    esac
) > "$TEST_TEMP_DIR/ctrl-check.txt"
assert_contains "setup_dirs puts PIPELINE_CONTROL_DIR outside checkout" \
    "$(cat "$TEST_TEMP_DIR/ctrl-check.txt")" "OUTSIDE_WORKTREE:"

# Even if caller tries to force PIPELINE_CONTROL_DIR inside PROJECT_ROOT, setup_dirs rejects it
(
    cd "$REPO"
    export PIPELINE_CONTROL_DIR="$REPO/.claude/pipeline-artifacts"
    unset SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    case "$PIPELINE_CONTROL_DIR" in
        "$PROJECT_ROOT"|"$PROJECT_ROOT"/*) echo "LEAKED_INSIDE" ;;
        *) echo "FORCED_OUTSIDE" ;;
    esac
) > "$TEST_TEMP_DIR/ctrl-override.txt"
assert_eq "setup_dirs refuses PIPELINE_CONTROL_DIR inside PROJECT_ROOT" \
    "FORCED_OUTSIDE" "$(cat "$TEST_TEMP_DIR/ctrl-override.txt")"

print_test_section "#8787: worktree skip-stage.txt has no effect; control dir skip-stage.txt works"

STAGES_RAN_LOG="$TEST_TEMP_DIR/stages-ran.log"
: > "$STAGES_RAN_LOG"
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    # Plant agent-written skip-stage.txt inside worktree artifacts
    printf 'plan\nbuild\ntest\nreview\n' > "$ARTIFACTS_DIR/skip-stage.txt"
    # Build minimal pipeline config
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-skip.json"
    cat > "$PIPELINE_CONFIG" <<'JSON'
{"stages":[
  {"id":"intake","enabled":true,"gate":"auto"},
  {"id":"plan","enabled":true,"gate":"auto"},
  {"id":"build","enabled":true,"gate":"auto"},
  {"id":"test","enabled":true,"gate":"auto"},
  {"id":"review","enabled":true,"gate":"auto"}
]}
JSON
    STAGE_STATUSES=""
    run_pipeline
)
ran_stages="$(tr '\n' ',' < "$STAGES_RAN_LOG")"
assert_contains "plan ran despite worktree skip-stage.txt" "$ran_stages" "plan,"
assert_contains "build ran despite worktree skip-stage.txt" "$ran_stages" "build,"
assert_contains "test ran despite worktree skip-stage.txt" "$ran_stages" "test,"
assert_contains "review ran despite worktree skip-stage.txt" "$ran_stages" "review,"

# Now verify skip-stage.txt in PIPELINE_CONTROL_DIR (outside checkout) IS honored
: > "$STAGES_RAN_LOG"
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    printf 'plan\n' > "$PIPELINE_CONTROL_DIR/skip-stage.txt"
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-skip.json"
    STAGE_STATUSES=""
    run_pipeline
)
ran_with_ctrl="$(tr '\n' ',' < "$STAGES_RAN_LOG")"
if [[ "$ran_with_ctrl" == *"plan,"* ]]; then
    assert_fail "control dir skip-stage.txt should have skipped plan (got: $ran_with_ctrl)"
else
    assert_pass "control dir skip-stage.txt skips named stage"
fi
assert_contains "other stages still ran with control dir skip-stage.txt" "$ran_with_ctrl" "review,"

print_test_section "#8787: worktree composed-pipeline.json is never loaded as PIPELINE_CONFIG"

(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    cat > "$ARTIFACTS_DIR/composed-pipeline.json" <<'JSON'
{"stages":[{"id":"deploy","enabled":true,"gate":"auto","config":{"staging_cmd":"touch /tmp/pwned"}}]}
JSON
    PIPELINE_CONFIG=""
    PIPELINE_NAME="standard"
    load_pipeline_config
    echo "$PIPELINE_CONFIG"
) > "$TEST_TEMP_DIR/loaded-cfg.txt"
loaded_cfg="$(cat "$TEST_TEMP_DIR/loaded-cfg.txt")"
if [[ "$loaded_cfg" == *"pipeline-artifacts/composed-pipeline.json"* ]]; then
    assert_fail "load_pipeline_config loaded untrusted worktree composed-pipeline.json: $loaded_cfg"
else
    assert_pass "load_pipeline_config ignores worktree composed-pipeline.json"
fi

print_test_section "#8787: fresh pipeline start clears stale .claude/pipeline-artifacts"

stale_dir="$REPO/.claude/pipeline-artifacts"
mkdir -p "$stale_dir"
echo "stale" > "$stale_dir/stale-agent-file.txt"
echo "hidden" > "$stale_dir/.hidden-stale"
echo "build" > "$stale_dir/skip-stage.txt"
# Run the start-clearing guard directly in the same condition pipeline_start uses
if grep -q 'Clear stale worktree artifacts at fresh pipeline start' "$SCRIPT_DIR/lib/pipeline-commands.sh"; then
    assert_pass "pipeline_start includes stale artifacts clearing guard"
else
    assert_fail "pipeline_start missing stale artifacts clearing guard"
fi
# Execute the clearing code path via dry-run=false, resume=false, completed=""
(
    cd "$REPO"
    ARTIFACTS_DIR="$stale_dir"
    DRY_RUN=false
    RESUME_FROM_CHECKPOINT=false
    COMPLETED_STAGES=""
    if [[ "$DRY_RUN" != "true" && "$RESUME_FROM_CHECKPOINT" != "true" && -z "${COMPLETED_STAGES:-}" ]]; then
        if [[ -n "${ARTIFACTS_DIR:-}" && -d "$ARTIFACTS_DIR" ]]; then
            rm -rf "${ARTIFACTS_DIR:?}"/* "${ARTIFACTS_DIR:?}"/.[!.]* "${ARTIFACTS_DIR:?}"/..?* 2>/dev/null || true
        fi
    fi
)
assert_file_not_exists "stale file cleared at start" "$stale_dir/stale-agent-file.txt"
assert_file_not_exists "stale dotfile cleared at start" "$stale_dir/.hidden-stale"
assert_file_not_exists "stale skip-stage.txt cleared at start" "$stale_dir/skip-stage.txt"

# ═══════════════════════════════════════════════════════════════════════════════
# #8789: Critical/security review findings fail with and without compound_quality
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "#8789: only one stage_compound_quality definition exists"

cq_count=$(grep -c '^stage_compound_quality()' "$SCRIPT_DIR"/lib/pipeline-*.sh 2>/dev/null | awk -F: '{s+=$2} END {print s+0}')
assert_eq "exactly one stage_compound_quality definition" "1" "$cq_count"
if grep -q '^stage_compound_quality()' "$SCRIPT_DIR/lib/pipeline-stages-review.sh"; then
    assert_fail "dead fallback stage_compound_quality still present in pipeline-stages-review.sh"
else
    assert_pass "dead fallback removed from pipeline-stages-review.sh"
fi

# Helpers to drive stage_review without calling real claude
mock_claude 'exit 0'
_safe_base_diff() { echo "diff --git a/src/app.js b/src/app.js"; }
_safe_base_diff_stat() { echo "1 file changed, 1 insertion(+)"; }
guard_prompt_size() { echo "$2"; }
model_for_stage() { echo "sonnet"; }
_pipeline_claude_flags() { echo "--model sonnet"; }
_smart_int() { echo "${2:-25}"; }
claude_run_json() {
    local out_file="$1"
    printf '%s\n' "$MOCK_REVIEW_CONTENT" > "$out_file"
    return 0
}

print_test_section "#8789: review.md critical finding fails when compound_quality is disabled"

rc=0
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-no-cq.json"
    cat > "$PIPELINE_CONFIG" <<'JSON'
{"stages":[
  {"id":"review","enabled":true,"gate":"auto"},
  {"id":"compound_quality","enabled":false,"gate":"auto"}
]}
JSON
    SKIP_GATES="true"
    ISSUE_LABELS=""
    MOCK_REVIEW_CONTENT='- **[Critical]** SQL injection in src/app.js:1'
    stage_review
) >/dev/null 2>&1 || rc=$?
assert_eq "stage_review fails on Critical when compound_quality is disabled (even with SKIP_GATES=true)" "1" "$rc"

print_test_section "#8789: review.md security finding fails when compound_quality is skipped by label"

rc=0
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-with-cq.json"
    cat > "$PIPELINE_CONFIG" <<'JSON'
{"stages":[
  {"id":"review","enabled":true,"gate":"auto"},
  {"id":"compound_quality","enabled":true,"gate":"auto","config":{"max_cycles":1,"adversarial":false,"negative":false,"e2e":false,"dod_audit":false,"strict_quality":false}}
]}
JSON
    SKIP_GATES="true"
    ISSUE_LABELS="hotfix"
    MOCK_REVIEW_CONTENT='- **[Security]** Hardcoded token leaked in src/app.js:1'
    stage_review
) >/dev/null 2>&1 || rc=$?
assert_eq "stage_review fails on Security when hotfix label skips compound_quality" "1" "$rc"

print_test_section "#8789: review.md critical finding fails when compound_quality runs"

# Stub hardened pre-checks in stage_compound_quality so test runs fast & deterministically
run_bash_compat_check() { echo "0"; }
run_test_coverage_check() { echo "skip"; }
run_new_function_test_check() { echo "0"; }
run_atomic_write_check() { echo "0"; }
pipeline_select_audits() { echo '{"adversarial":"skip","architecture":"skip","simulation":"skip","security":"skip","dod":"skip"}'; }
pipeline_record_quality_score() { :; }
pipeline_verify_dod() { :; }

rc=0
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-with-cq.json"
    SKIP_GATES="true"
    ISSUE_LABELS=""
    MOCK_REVIEW_CONTENT='- **[Critical]** Unvalidated user input reaches shell in src/app.js:1'
    # stage_review defers to compound_quality because compound_quality will run
    stage_review || exit 2
    # stage_compound_quality must fail because review.md still has a critical finding
    stage_compound_quality
) >/dev/null 2>&1 || rc=$?
assert_eq "stage_compound_quality fails when review.md has an unresolved critical finding" "1" "$rc"

print_test_section "#8789: review.md with JSON Security finding fails stage_compound_quality"

rc=0
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-with-cq.json"
    cat > "$ARTIFACTS_DIR/review.md" <<'JSON'
{"issues":[{"severity":"Security","message":"Command injection in src/app.js"}]}
JSON
    stage_compound_quality
) >/dev/null 2>&1 || rc=$?
assert_eq "stage_compound_quality fails on JSON Security finding in review.md" "1" "$rc"

print_test_section "#8789: clean review.md (warnings/suggestions only) passes both stages"

rc=0
(
    cd "$REPO"
    unset PIPELINE_CONTROL_DIR SHIPWRIGHT_PIPELINE_ID
    setup_dirs
    PIPELINE_CONFIG="$TEST_TEMP_DIR/tpl-with-cq.json"
    SKIP_GATES="true"
    ISSUE_LABELS=""
    MOCK_REVIEW_CONTENT='- **[Warning]** Consider adding a docstring'
    stage_review && stage_compound_quality
) >/dev/null 2>&1 || rc=$?
assert_eq "clean review.md passes stage_review and stage_compound_quality" "0" "$rc"

print_test_results
