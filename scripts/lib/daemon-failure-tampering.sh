#!/usr/bin/env bash
# daemon-failure-tampering.sh — tampering refusal classification and report copy (#8671).
# Sourced by scripts/lib/daemon-failure.sh. Bash 3.2 compatible.

[[ -n "${_DAEMON_FAILURE_TAMPERING_LOADED:-}" ]] && return 0
_DAEMON_FAILURE_TAMPERING_LOADED=1

# _daemon_is_tampering_refused <log_path> <tail_content> — 0 when the latest pipeline run in log_path
# carries the [pipeline-refused:tampering] marker. Earlier runs in the same issue log do not match.
_daemon_is_tampering_refused() {
    local log_path="$1" tail_content="$2" run_start run_section
    run_start=$(grep -n '^===== Pipeline run ' "$log_path" 2>/dev/null | tail -1 | cut -d: -f1 || true)
    if [[ -n "$run_start" ]]; then
        run_section=$(tail -n +"$run_start" "$log_path" 2>/dev/null || true)
    else
        run_section="$tail_content"
    fi
    [[ "$run_section" == *"[pipeline-refused:tampering]"* ]]
}

# _daemon_failure_report_copy <failure_class> <issue_num> — sets _DF_FAIL_TITLE, _DF_FAIL_INTRO,
# _DF_FAIL_FOOTER, and _DF_NOTIFY_TITLE for the final failure comment and notification.
_daemon_failure_report_copy() {
    local failure_class="$1" issue_num="$2"
    _DF_FAIL_TITLE="## ❌ Pipeline Failed"
    _DF_FAIL_INTRO="The autonomous pipeline encountered an error."
    _DF_FAIL_FOOTER="_Re-add the \`${WATCH_LABEL}\` label to retry._"
    _DF_NOTIFY_TITLE="Pipeline Failed — Issue #${issue_num}"
    if [[ "$failure_class" == "tampering_refused" ]]; then
        _DF_FAIL_TITLE="## ❌ Refused: possible tampering (tampering_refused)"
        _DF_FAIL_INTRO="The pipeline refused to start: the checkout does not match its recorded origin. It was not retried."
        _DF_FAIL_FOOTER="_Not retried. A person must check the checkout. See the base-repin docs (\`shipwright pipeline base-repin\`) before re-adding the label._"
        _DF_NOTIFY_TITLE="Pipeline Refused (possible tampering) — Issue #${issue_num}"
    fi
}
