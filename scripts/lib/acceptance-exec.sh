#!/usr/bin/env bash
# lib/acceptance-exec.sh — the acceptance tests (ADR-0015) for the TypeScript pipeline.
#
#   acceptance-exec.sh prepare --root DIR --result FILE --test-cmd CMD
#   acceptance-exec.sh gate    --root DIR --result FILE
#
# The executable form of lib/acceptance-tests.sh for a caller that is not bash
# (src/adapters/delivery/script-acceptance.ts).
#   prepare   writes, proves red, commits and locks the tests, or reuses this branch's lock.
#   gate      restores and runs the locked tests, with the integrity check. Restored files are
#             committed: the next patch handoff refuses a checkout with uncommitted changes, and the
#             PR must carry the locked tests.
#
# Input comes from the environment: SW_ACCEPTANCE (the mode), GOAL, ISSUE_BODY, ISSUE_NUMBER and
# CLAUDE_MODEL, and for `prepare` ACCEPTANCE_OBJECTION: why the engineer says that no correct change can
# pass the locked tests (ADR-0058). Progress lines go to stdout; the outcome goes to FILE as one JSON object:
#   {"status": "locked|not_testable|failed|passed|warned|none", "detail", "brief",
#    "tests": [paths], "lockFile": the lock that the gate trusts, "replaced": why the first locked tests were replaced, "verdict": what the reader
#    said about an objection, "inputTokens", "outputTokens", "costUsd"}
# Exit 0 whenever FILE was written, whatever the status; anything else means "could not run".
set -euo pipefail

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_DIR="$(dirname "$LIB_DIR")"
# shellcheck source=lib/helpers.sh
source "$LIB_DIR/helpers.sh"
# shellcheck source=lib/compat.sh
source "$LIB_DIR/compat.sh"
# shellcheck source=lib/untrusted.sh
source "$LIB_DIR/untrusted.sh"
# shellcheck source=lib/acceptance-tests.sh
source "$LIB_DIR/acceptance-tests.sh"
# shellcheck source=lib/acceptance-objection.sh
source "$LIB_DIR/acceptance-objection.sh"

usage() { echo "usage: acceptance-exec.sh prepare|gate --root DIR --result FILE [--test-cmd CMD]" >&2; exit 2; }

SUB="${1:-}"
[[ "$SUB" == "prepare" || "$SUB" == "gate" ]] || usage
shift
PROJECT_ROOT="" RESULT="" ACC_TEST_CMD=""
while [[ $# -gt 0 ]]; do
    [[ $# -ge 2 ]] || usage
    case "$1" in
        --root) PROJECT_ROOT="$2" ;;
        --result) RESULT="$2" ;;
        --test-cmd) ACC_TEST_CMD="$2" ;;
        *) usage ;;
    esac
    shift 2
done
[[ -d "$PROJECT_ROOT" && -n "$RESULT" ]] || usage

# The issue text is for the writer's prompt only; test commands do not need it in their environment.
export -n GOAL ISSUE_BODY ACCEPTANCE_OBJECTION 2>/dev/null || true
ARTIFACTS_DIR="$PROJECT_ROOT/.claude/pipeline-artifacts"
mkdir -p "$ARTIFACTS_DIR"
TOTAL_INPUT_TOKENS=0 TOTAL_OUTPUT_TOKENS=0 TOTAL_COST_USD=0

# The same identity as handoff_apply, so a runner without a git identity can commit.
GIT_AUTHOR_NAME="${HANDOFF_AUTHOR_NAME:-shipwright-pipeline}"
GIT_AUTHOR_EMAIL="${HANDOFF_AUTHOR_EMAIL:-pipeline@shipwright.local}"
export GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

# write_result STATUS DETAIL — the outcome, with the lock's tests and the builder's brief.
write_result() {
    local lock lock_file="" tests='[]' brief="" replaced=""
    lock=$(acceptance_lock_file)
    if [[ "$1" != "failed" && "$1" != "none" && "$1" != "not_testable" && -f "$lock" ]]; then
        lock_file="$lock"
        tests=$(jq -c '[.tests[]?.path]' "$lock")
        brief=$(acceptance_build_brief)
        replaced=$(head -c 2000 "$(acceptance_replaced_file)" 2>/dev/null || true)
    fi
    jq -n --arg status "$1" --arg detail "$2" --arg brief "$brief" --argjson tests "$tests" \
        --arg replaced "$replaced" --arg verdict "${ACCEPTANCE_VERDICT:-}" \
        --arg lock "$lock_file" \
        --argjson in "${TOTAL_INPUT_TOKENS:-0}" --argjson out "${TOTAL_OUTPUT_TOKENS:-0}" \
        --argjson usd "${TOTAL_COST_USD:-0}" \
        '{status: $status, detail: $detail, brief: $brief, tests: $tests, lockFile: $lock, replaced: $replaced, verdict: $verdict,
          inputTokens: $in, outputTokens: $out, costUsd: $usd}' > "$RESULT"
}

run_prepare() {
    [[ -n "$ACC_TEST_CMD" ]] || usage
    local reason
    # Only this run's attempts may explain why it locked nothing.
    rm -f "$ARTIFACTS_DIR/acceptance-red.log" "$(acceptance_attempts_file)"
    if [[ -n "${ACCEPTANCE_OBJECTION:-}" ]]; then
        if ! acceptance_reconsider "$ACC_TEST_CMD" "$ACCEPTANCE_OBJECTION"; then
            write_result failed "a locked test was withdrawn as wrong, and no new one could be proven red
$(acceptance_failure_detail)"
            return 0
        fi
    elif ! acceptance_lock_current; then
        rm -f "$(acceptance_replaced_file)"
    fi
    if ! acceptance_generate "$ACC_TEST_CMD"; then
        reason=$(acceptance_failure_detail)
        write_result failed "$reason"
        return 0
    fi
    if acceptance_lock_current; then
        write_result locked ""
        return 0
    fi
    reason=$(jq -r '.not_testable // empty' "$(acceptance_manifest_file)" 2>/dev/null || true)
    if [[ -n "$reason" ]]; then
        write_result not_testable "$reason"
    else
        write_result failed "the acceptance tests were written but their lock is not on this branch"
    fi
}

# commit_restored — commits the locked files the gate put back, and nothing else.
commit_restored() {
    local paths=() p
    while IFS= read -r p; do
        [[ -z "$p" || "$p" == /* || "$p" == *..* ]] && continue
        paths+=("$p")
    done < <(jq -r '.tests[]?.path // empty' "$(acceptance_lock_file)")
    [[ ${#paths[@]} -gt 0 ]] || return 0
    _handoff_in "$PROJECT_ROOT" diff --quiet HEAD -- "${paths[@]}" && return 0
    _handoff_in "$PROJECT_ROOT" commit -q --no-verify \
        -m "test: restore the locked acceptance tests" -- "${paths[@]}"
}

# lock_went_missing — 0 when the artifacts say this branch's tests were locked. The copy there is
# never used as the lock; it only shows that skipping the gate would be wrong.
lock_went_missing() {
    local commit
    commit=$(jq -r '.commit // empty' "$ARTIFACTS_DIR/acceptance-lock.json" 2>/dev/null || true)
    [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || return 1
    git -C "$PROJECT_ROOT" merge-base --is-ancestor "$commit" HEAD 2>/dev/null
}

run_gate() {
    local log="$RESULT.log" rc=0
    if ! acceptance_lock_current; then
        if lock_went_missing; then
            write_result failed "the acceptance tests of this branch were locked, but the lock is missing from the state directory ($(acceptance_lock_file)); run the build stage again"
        else
            write_result none ""
        fi
        return 0
    fi
    : > "$log"
    acceptance_gate "$log" || rc=$?
    commit_restored
    if [[ "$rc" -ne 0 ]]; then
        write_result failed "$(tail -c 6000 "$log")"
    elif [[ "$(acceptance_mode)" == "warn" ]] && grep -q '^✗ ' "$ARTIFACTS_DIR/acceptance-green.log"; then
        write_result warned "$(tail -c 3000 "$ARTIFACTS_DIR/acceptance-green.log")"
    else
        write_result passed ""
    fi
    rm -f "$log"
}

"run_$SUB"
