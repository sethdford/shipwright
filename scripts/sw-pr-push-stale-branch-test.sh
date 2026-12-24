#!/usr/bin/env bash
# Acceptance tests: the pr stage's branch push when origin already has the branch from an earlier attempt.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/sw-pr-push.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null HOME="$T/home"
mkdir -p "$HOME"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL: $1"; }

# ── stubs the pipeline normally provides ──
EVENTS="$T/events"; : > "$EVENTS"
info() { :; }; warn() { :; }; success() { :; }
error() { echo "ERROR: $*" >&2; }
emit_event() { echo "$*" >> "$EVENTS"; }
RACE=0
sw_git_push() {
    while [[ "${1:-}" == --key || "${1:-}" == --dir || "${1:-}" == --timeout ]]; do shift 2; done
    [[ "${1:-}" == "--" ]] && shift
    if [[ "$RACE" == 1 ]]; then
        local r; r="$(mktemp -d "$T/race.XXXXXX")"
        git clone -q "$ORIGIN" "$r" >/dev/null 2>&1 || true
        ( cd "$r" && { git checkout -q "$GIT_BRANCH" 2>/dev/null || git checkout -q -b "$GIT_BRANCH"; }
          echo "$RANDOM$RANDOM" > race.txt; git add race.txt; git commit -qm race; git push -q origin "$GIT_BRANCH" ) >/dev/null 2>&1 || true
    fi
    git push "$@"
}
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib/pipeline-stages-delivery.sh" 2>/dev/null || true
# the sourced lib may define its own helpers; re-assert our stubs afterwards
info() { :; }; warn() { :; }; success() { :; }
error() { echo "ERROR: $*" >&2; }
emit_event() { echo "$*" >> "$EVENTS"; }
sw_git_push() {
    while [[ "${1:-}" == --key || "${1:-}" == --dir || "${1:-}" == --timeout ]]; do shift 2; done
    [[ "${1:-}" == "--" ]] && shift
    if [[ "$RACE" == 1 ]]; then
        local r; r="$(mktemp -d "$T/race.XXXXXX")"
        git clone -q "$ORIGIN" "$r" >/dev/null 2>&1 || true
        ( cd "$r" && { git checkout -q "$GIT_BRANCH" 2>/dev/null || git checkout -q -b "$GIT_BRANCH"; }
          echo "$RANDOM$RANDOM" > race.txt; git add race.txt; git commit -qm race; git push -q origin "$GIT_BRANCH" ) >/dev/null 2>&1 || true
    fi
    git push "$@"
}

# scenario: origin with main, optional earlier-attempt branch; run clone has NO tracking ref for the branch
new_scenario() { # name branch mode(none|ancestor|diverged)
    local name="$1"; GIT_BRANCH="$2"; local mode="$3"
    ORIGIN="$T/$name-origin.git"; WORK="$T/$name-work"
    git init -q --bare -b main "$ORIGIN"
    local seed="$T/$name-seed"
    git clone -q "$ORIGIN" "$seed" >/dev/null 2>&1 || true
    ( cd "$seed"; { git checkout -q -b main 2>/dev/null || true; }
      echo base > f; git add f; git commit -qm base; git push -q origin main
      case "$mode" in
        ancestor) git checkout -q -b "$GIT_BRANCH"; echo prev > prev.txt; git add prev.txt; git commit -qm prev; git push -q origin "$GIT_BRANCH" ;;
        diverged) git checkout -q -b "$GIT_BRANCH"; echo old > old.txt; git add old.txt; git commit -qm earlier-attempt; git push -q origin "$GIT_BRANCH" ;;
      esac ) >/dev/null 2>&1
    REMOTE_SHA_BEFORE="$(git --git-dir="$ORIGIN" rev-parse "refs/heads/$GIT_BRANCH" 2>/dev/null || echo none)"
    git clone -q --single-branch --branch main "$ORIGIN" "$WORK" >/dev/null 2>&1
    cd "$WORK"
    git checkout -q -b "$GIT_BRANCH"
    if [[ "$mode" == ancestor ]]; then git fetch -q origin "$GIT_BRANCH"; git merge -q --ff-only FETCH_HEAD; fi
    echo "new-$name" > new.txt; git add new.txt; git commit -qm "this run"
    export GIT_BRANCH ORIGIN
    : > "$EVENTS"
}
run_push() { OUT=""; RC=0; OUT="$(pr_push_branch 2>&1)" || RC=$?; }
remote_tip() { git --git-dir="$ORIGIN" rev-parse "refs/heads/$GIT_BRANCH" 2>/dev/null || echo none; }

if ! declare -F pr_push_branch >/dev/null; then
    pr_push_branch() { echo "pr_push_branch is not defined"; return 127; }
fi

for b in feat/issue-119-alpha feat/issue-7-beta; do
    # AC-1: earlier attempt left a diverged branch -> push succeeds, remote ends at this run's HEAD
    new_scenario "div-${b//\//-}" "$b" diverged; RACE=0; run_push
    if [[ $RC -eq 0 && "$(remote_tip)" == "$(git rev-parse HEAD)" ]]; then ok "AC-1: diverged stale branch ($b) is replaced and pushed"
    else bad "AC-1: diverged stale branch ($b) rc=$RC out=$OUT"; fi

    # AC-2: no remote branch -> plain push works
    new_scenario "none-${b//\//-}" "$b" none; RACE=0; run_push
    if [[ $RC -eq 0 && "$(remote_tip)" == "$(git rev-parse HEAD)" ]]; then ok "AC-2: first push of a new branch ($b)"
    else bad "AC-2: first push of a new branch ($b) rc=$RC out=$OUT"; fi

    # AC-3: remote tip is an ancestor -> fast-forward, earlier commits kept
    new_scenario "anc-${b//\//-}" "$b" ancestor; RACE=0; run_push
    if [[ $RC -eq 0 && "$(remote_tip)" == "$(git rev-parse HEAD)" ]] && git merge-base --is-ancestor "$REMOTE_SHA_BEFORE" HEAD; then ok "AC-3: fast-forward when remote is behind ($b)"
    else bad "AC-3: fast-forward when remote is behind ($b) rc=$RC out=$OUT"; fi

    # AC-4: someone pushes between fetch and push -> stop, remote untouched, message says what to do
    new_scenario "race-${b//\//-}" "$b" diverged; RACE=1; run_push; RACE=0
    tip="$(remote_tip)"
    short="$(echo "$tip" | cut -c1-7)"
    if [[ $RC -ne 0 && "$tip" != "$(git rev-parse HEAD)" && "$OUT" == *"$b"* && "$OUT" == *"$short"* && "$OUT" =~ [Dd]elete ]]; then ok "AC-4: lost race stops with an actionable message ($b)"
    else bad "AC-4: lost race ($b) rc=$RC tip=$tip out=$OUT"; fi

    # AC-5: that stop emits pr.push_rejected naming branch and sha
    if grep -q "pr.push_rejected" "$EVENTS" && grep -q "$b" "$EVENTS" && grep -q "$short" "$EVENTS"; then ok "AC-5: pr.push_rejected emitted ($b)"
    else bad "AC-5: pr.push_rejected emitted ($b): $(cat "$EVENTS")"; fi
done

# AC-6: stage_pr no longer swallows git's stderr nor uses a bare force
if grep -nE 'sw_git_push -u origin "\$GIT_BRANCH"[^|]*2>/dev/null' "$SCRIPT_DIR/lib/pipeline-stages-delivery.sh" >/dev/null; then
    bad "AC-6: stage_pr still discards push stderr"
else ok "AC-6: stage_pr does not discard push stderr"; fi
if grep -nE 'sw_git_push[^#]* (--force|-f)( |$)' "$SCRIPT_DIR/lib/pipeline-stages-delivery.sh" >/dev/null; then
    bad "AC-6: bare --force present"
else ok "AC-6: no bare --force"; fi
if grep -q 'pr_push_branch' "$SCRIPT_DIR/lib/pipeline-stages-delivery.sh"; then ok "AC-6: stage_pr uses pr_push_branch"; else bad "AC-6: stage_pr does not use pr_push_branch"; fi

echo "passed=$PASS failed=$FAIL"
[[ $FAIL -eq 0 ]]
