#!/usr/bin/env bash
# pipeline-test-judge.sh — differential test stage judgement and process-group test execution (#8663, #8671).
# Sourced by scripts/lib/pipeline-stages-build.sh. Bash 3.2 compatible.

[[ -n "${_PIPELINE_TEST_JUDGE_LOADED:-}" ]] && return 0
_PIPELINE_TEST_JUDGE_LOADED=1

# shellcheck source=lib/test-gate-baseline.sh
source "$(dirname "${BASH_SOURCE[0]}")/test-gate-baseline.sh"
# shellcheck source=lib/pipeline-base.sh
source "$(dirname "${BASH_SOURCE[0]}")/pipeline-base.sh"

_pipeline_test_base_valid() {
    local base="$1" root="$2"
    if [[ -z "$base" ]] || ! git -C "$root" rev-parse --verify -q "${base}^{commit}" >/dev/null 2>&1; then
        warn "Test stage: no recorded base commit; blocking without a differential judgement"
        return 1
    fi
    if ! pipeline_base_nm_unchanged_now "$root"; then
        warn "Test stage: node_modules changed since the pipeline started; blocking without a differential judgement"
        return 1
    fi
    if [[ "$(git -C "$root" rev-parse HEAD 2>/dev/null)" == "$base" ]]; then
        warn "Test stage: HEAD is the recorded base (no pipeline commits); blocking without a differential judgement"
        return 1
    fi
    if ! git -C "$root" merge-base --is-ancestor "$base" HEAD 2>/dev/null; then
        warn "Test stage: the recorded base is not an ancestor of HEAD; blocking"
        return 1
    fi
    return 0
}

_pipeline_test_preexisting_list() {
    local new_suites
    new_suites="$(printf '%s\n' "$TG_NEW_FAILURES" | awk -F'::' 'NF > 1 { print $1 }' | sort -u)"
    printf '%s\n' "$TG_UNITS" | grep -vE '::(total|ran|files|fail|error|skip)=' \
        | grep -vxF -f <(printf '%s\n' "$TG_NEW_FAILURES") | grep -v '^$' \
        | NEW_SUITES="$new_suites" awk 'BEGIN { n = split(ENVIRON["NEW_SUITES"], a, "\n"); for (i = 1; i <= n; i++) suite[a[i]] = 1 }
            { p = index($0, "::"); if (p > 0) { rest = substr($0, p + 2)
                  if ((substr($0, 1, p - 1) in suite) && (rest ~ /^(exit=|total=)/ || rest == "INCOMPLETE" || rest == "TIMEOUT" || rest == "UNORDERED")) next }
              print }' || true
}

# _pipeline_test_judge <cmd> <exit> <log> — judge a failing test command against the recorded base commit.
_pipeline_test_judge() {
    local cmd="$1" rc="$2" log="$3" base="" root="." pre="" judged=0
    if [[ -n "${_PB_INIT_DONE:-}" ]]; then base="$_PB_BASE"; root="$_PB_ROOT"; fi
    _pipeline_test_base_valid "$base" "$root" || return 1
    local LOOP_START_COMMIT="$base"
    tg_begin_gate
    if ! pipeline_base_nm_unchanged_now "$root"; then
        warn "Test stage: node_modules changed while the test command ran; blocking without a differential judgement"
        return 1
    fi
    if SW_TEST_JAIL="" tg_judge_units "$cmd" "$rc" "$_PT_HEAD_UNITS" "$_PT_HEAD_PARSABLE" "${SW_TEST_TIMEOUT:-900}" 1; then judged=1; fi
    if ! pipeline_base_nm_unchanged_now "$root"; then
        warn "Test stage: node_modules changed while the base commit ran; blocking"
        printf '\nBLOCKING: node_modules changed while the base commit ran, so the judgement cannot be trusted. Fix the failures.\n' >> "$log"
        return 1
    fi
    if [[ "$judged" == 1 ]]; then
        info "Test failures are pre-existing on the base commit ${base:0:8}; not blocking the stage"
        printf '\n%s\n' "$(tg_verdict_text)" >> "$log"
        return 0
    fi
    if [[ "$TG_VERDICT" == "new-failures" ]]; then
        pre="$(_pipeline_test_preexisting_list)"
    fi
    {
        printf '\n%s\n' "$(tg_verdict_text)"
        if [[ -n "$pre" ]]; then
            printf 'PRE-EXISTING, not blocking (these also fail on the base commit). Do NOT fix them; they are not part of this task: %s\n' "$(printf '%s' "$pre" | tr '\n' ' ')"
        fi
    } >> "$log"
    return 1
}

# _pipeline_run_test_group <run_dir> <log> <cmd> — runs the HEAD test command in its own process group,
# kills the group on return, and parses the log into parent-held variables before the base runs.
_pipeline_run_test_group() {
    local run_dir="$1" log="$2" cmd="$3" pid rc=0
    set -m
    ( cd "$run_dir" && FAIL_LOG_LINES=100000 sw_test_gate_run "$cmd" ) > "$log" 2>&1 < /dev/null &
    pid=$!
    set +m
    wait "$pid" || rc=$?
    kill -KILL -- "-$pid" 2>/dev/null || true
    _PT_HEAD_UNITS=""; _PT_HEAD_PARSABLE=""
    tg_parse_log "$log"
    _PT_HEAD_UNITS="$TG_UNITS"; _PT_HEAD_PARSABLE="$TG_PARSABLE"
    return "$rc"
}
