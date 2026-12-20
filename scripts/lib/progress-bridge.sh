#!/usr/bin/env bash
# shellcheck shell=bash
# progress-bridge.sh — per-iteration progress verdict from the TypeScript assessor (W2-05, W2-06).
# Each iteration with a test signal appends a snapshot to PROGRESS_HISTORY_FILE, then asks
# `shipwright progress assess`. An iteration without a test signal records nothing (C5).
# Fails closed: an assessor error is never "progressing"; an unwritable history is a plateau.
[[ -n "${_PROGRESS_BRIDGE_LOADED:-}" ]] && return 0
_PROGRESS_BRIDGE_LOADED=1
_PROGRESS_BRIDGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PROGRESS_VERDICT="progressing"
PROGRESS_RECORDED="false"

# _progress_git_signals — prints "<diff_lines> <new_commits>" for committed work since LOOP_START_COMMIT
# (0 0 if unset). The loop commits after each iteration, so uncommitted edits are not counted.
_progress_git_signals() {
    local root="${PROJECT_ROOT:-.}" start="${LOOP_START_COMMIT:-}"
    if [[ -z "$start" ]]; then
        echo "0 0"
        return 0
    fi
    local stat diff_lines commits
    stat=$(git -C "$root" diff --shortstat "${start}..HEAD" 2>/dev/null || true)
    diff_lines=$(awk '{ for (i = 1; i <= NF; i++) { if ($i ~ /^insertion/) a += $(i-1); if ($i ~ /^deletion/) d += $(i-1) } } END { print a + d + 0 }' <<<"$stat")
    commits=$(git -C "$root" rev-list --count "${start}..HEAD" 2>/dev/null || echo 0)
    echo "${diff_lines:-0} ${commits:-0}"
}

# _progress_fingerprint <test_output> — failure fingerprint of red tests, from the TS classifier.
_progress_fingerprint() {
    local output="$1" bun_bin="${SW_BUN:-bun}"
    local cli="${SW_TS_CLI:-${_PROGRESS_BRIDGE_DIR}/../../src/cli.ts}"
    [[ -n "$output" ]] || { echo ""; return 0; }
    local tmp out rc=0
    tmp=$(mktemp) || { echo ""; return 0; }
    printf '%s\n' "$output" > "$tmp"
    out=$("$bun_bin" "$cli" failure classify --log "$tmp" --json 2>/dev/null) || rc=$?
    rm -f "$tmp"
    if [[ "$rc" -ne 0 && "$rc" -ne 3 ]]; then echo ""; return 0; fi
    jq -r '.fingerprint // empty' <<<"$out" 2>/dev/null || echo ""
    return 0
}

# _progress_append_snapshot <hist> <index> <tests_passed> <iter_log>
_progress_append_snapshot() {
    local hist="$1" index="$2" tests_passed="$3" iter_log="$4"
    local failing='[]' fingerprint="" loop_complete=false
    if [[ "$tests_passed" == "false" ]]; then
        failing='["suite"]'
        fingerprint=$(_progress_fingerprint "${TEST_OUTPUT:-}")
    fi
    if [[ -n "$iter_log" && -f "$iter_log" ]] && grep -q "LOOP_COMPLETE" "$iter_log"; then
        loop_complete=true
    fi
    local signals diff_lines commits
    signals=$(_progress_git_signals)
    diff_lines=${signals%% *}
    commits=${signals##* }
    local snap existing='[]' tmp
    snap=$(jq -n --argjson i "$index" --argjson f "$failing" --argjson d "$diff_lines" \
        --argjson c "$commits" --arg e "$fingerprint" --argjson lc "$loop_complete" \
        '{index: $i, passingTests: null, failingTests: $f, diffLines: $d, newCommits: $c,
          errorFingerprint: (if $e == "" then null else $e end), loopCompleteClaimed: $lc}') || return 1
    [[ -s "$hist" ]] && existing=$(cat "$hist")
    tmp=$(mktemp "${hist}.tmp.XXXXXX") || return 1
    if ! jq --argjson s "$snap" '. + [$s]' <<<"$existing" > "$tmp"; then
        rm -f "$tmp"
        return 1
    fi
    mv "$tmp" "$hist" || { rm -f "$tmp"; return 1; }
}

# progress_bridge_record <iteration> <tests: true|false|""> <iteration_log>
# "" means no test signal (no test command, or no result): nothing is recorded, the verdict is
# "progressing", and the marker is left alone, so runs without tests are never marked stalled.
progress_bridge_record() {
    local index="$1" tests_passed="$2" iter_log="${3:-}"
    local bun_bin="${SW_BUN:-bun}"
    local cli="${SW_TS_CLI:-${_PROGRESS_BRIDGE_DIR}/../../src/cli.ts}"
    local hist="${PROGRESS_HISTORY_FILE:-}"
    PROGRESS_RECORDED="false"
    PROGRESS_VERDICT="progressing"
    [[ "$tests_passed" == "true" || "$tests_passed" == "false" ]] || return 0
    PROGRESS_VERDICT="plateau"
    [[ -n "$hist" ]] || return 0
    _progress_append_snapshot "$hist" "$index" "$tests_passed" "$iter_log" || return 0
    PROGRESS_RECORDED="true"

    local out rc=0
    out=$("$bun_bin" "$cli" progress assess --history "$hist" --json 2>/dev/null) || rc=$?
    case "$rc" in
        0) PROGRESS_VERDICT=$(jq -r '.kind // "plateau"' <<<"$out" 2>/dev/null || echo "plateau") ;;
        3) PROGRESS_VERDICT="stalled" ;;
        *) PROGRESS_VERDICT="plateau" ;;
    esac
    return 0
}

# progress_bridge_marker <verdict> — the run-scoped CI marker:
#   <!-- SHIPWRIGHT-PROGRESS: <run_id> <last-movement time|none> verdict=<verdict> -->
# The time moves only on a recorded progressing or converged verdict. Nothing is written when
# nothing was recorded this iteration.
progress_bridge_marker() {
    local verdict="$1" last_file="${PROGRESS_LAST_FILE:-}" marker_file="${PROGRESS_MARKER_FILE:-}"
    [[ -n "$last_file" && -n "$marker_file" ]] || return 0
    [[ "$PROGRESS_RECORDED" == "true" ]] || return 0
    if [[ "$verdict" == "progressing" || "$verdict" == "converged" ]]; then
        date -u +%Y-%m-%dT%H:%M:%SZ > "$last_file.tmp" && mv "$last_file.tmp" "$last_file"
    fi
    local last="none" run="${GITHUB_RUN_ID:-local}"
    [[ -s "$last_file" ]] && last=$(cat "$last_file")
    printf '<!-- SHIPWRIGHT-PROGRESS: %s %s verdict=%s -->\n' "$run" "$last" "$verdict" > "$marker_file.tmp" \
        && mv "$marker_file.tmp" "$marker_file"
    return 0
}
