#!/usr/bin/env bash
# Acceptance tests: sw-tmux-status.sh pipeline with the production state format.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/sw-tmux-stage.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
FAILS=0

render() { # $1 = state file content
    local d
    d="$(mktemp -d "$TMP/case.XXXXXX")"
    mkdir -p "$d/.claude" "$d/home"
    printf '%s\n' "$1" >"$d/.claude/pipeline-state.md"
    (cd "$d" && HOME="$d/home" bash "$REPO/scripts/sw-tmux-status.sh" pipeline 2>&1) || true
}

check() { # name, output, expected substring
    if [[ "$2" == *"$3"* ]]; then
        echo "  ✓ $1"
    else
        echo "  ✗ $1 — expected '$3' in output, got: '$2'"
        FAILS=$((FAILS + 1))
    fi
}

out="$(render $'current_stage: build\nstage_progress: intake:complete plan:complete build:running\nstages:\n  intake: complete\n  build: running')"
check "AC-1: current_stage: build renders BUILD badge" "$out" "BUILD"

out="$(render $'current_stage: test\nstages:\n  build: complete\n  test: running')"
check "AC-1: current_stage: test renders TEST badge" "$out" "TEST"

out="$(render $'stages:\n  intake: complete\n  build: complete\ncurrent_stage: review')"
check "AC-2: stages: header before current_stage does not hide the stage" "$out" "REVIEW"

out="$(render $'stage_progress: intake:complete plan:running\ncurrent_stage: plan\nstages:\n  plan: running')"
check "AC-3: stage_progress line is not taken as the stage" "$out" "PLAN"

out="$(render $'Stage: build')"
check "AC-4: legacy 'Stage: build' still renders BUILD" "$out" "BUILD"

if [[ $FAILS -gt 0 ]]; then
    echo "FAIL: $FAILS assertion(s) failed"
    exit 1
fi
echo "all passed"
exit 0
