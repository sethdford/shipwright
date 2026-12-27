#!/usr/bin/env bash
# waiting-run.sh — keep a pipeline run after its CI machine is gone, when it waits for a person (ADR-0057)
# or failed with its pull request open (ADR-0089).
#
#   waiting-run.sh save <dir>                  write the run into <dir>, or nothing when it cannot go on
#   waiting-run.sh fetch <run-id> <issue> <dir>  download it from an earlier run of shipwright-pipeline.yml
#   waiting-run.sh restore <dir> [failed]      put it into this checkout; prints the stage where it stopped.
#                                              A failed run needs the word: going on with it approves nothing
#
# A run lives in its branch, .claude/pipeline-state.md, the pipeline artifacts, the locked acceptance
# tests and the durability database. The signing keys in ~/.shipwright/keys never leave the machine:
# anyone who can read the repository can download an artifact.
set -euo pipefail

STATE_HOME="${SW_STATE_HOME:-$HOME/.shipwright}"
STATE_FILE=".claude/pipeline-state.md"
ARTIFACTS=".claude/pipeline-artifacts"
WORKFLOW=".github/workflows/shipwright-pipeline.yml"

die() { echo "waiting-run: $1" >&2; exit 1; }

# field <name> <file> — a top-level value of the state file, without its quotes.
field() { sed -n "s/^$1: *//p" "$2" | head -n 1 | tr -d '"'; }

# Before its pull request a failed run is built again from the base. After it, the branch on GitHub holds
# this run's commits, so only this run can go on.
can_go_on() {
    [[ -f "$STATE_FILE" ]] || return 1
    case "$(field status "$STATE_FILE")" in
        waiting_approval) return 0 ;;
        failed) grep -x '  pr: complete' "$STATE_FILE" >/dev/null ;;
        *) return 1 ;;
    esac
}

save() {
    local dir="$1" branch
    if ! can_go_on; then
        echo "waiting-run: the run neither waits for a person nor failed after its pull request; nothing to keep"
        return 0
    fi
    branch=$(field branch "$STATE_FILE")
    git check-ref-format --branch "$branch" >/dev/null || die "the state file names no branch"
    mkdir -p "$dir"
    cp "$STATE_FILE" "$dir/pipeline-state.md"
    git bundle create --quiet "$dir/work.bundle" "refs/heads/$branch"
    # A copy made by SQLite itself: the newest rows may still be in the write-ahead log.
    sqlite3 "$STATE_HOME/durability.db" ".backup '$dir/durability.db'"
    if [[ -d "$ARTIFACTS" ]]; then cp -R "$ARTIFACTS" "$dir/pipeline-artifacts"; fi
    if [[ -d "$STATE_HOME/acceptance" ]]; then cp -R "$STATE_HOME/acceptance" "$dir/acceptance"; fi
    echo "waiting-run: kept the run, which stopped at $(field current_stage "$STATE_FILE")"
}

fetch() {
    local run="$1" issue="$2" dir="$3" made_by
    [[ "$run" =~ ^[1-9][0-9]*$ ]] || die "not a run id: $run"
    [[ "$issue" =~ ^[1-9][0-9]*$ ]] || die "not an issue number: $issue"
    # Any workflow can upload an artifact, a pull request's too. Only a run of the pipeline on the
    # branch that this run is on may be continued.
    made_by=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run" \
        --jq '"\(.path | split("@")[0]) \(.event) \(.head_branch) \(.head_repository.full_name)"')
    [[ "$made_by" == "$WORKFLOW workflow_dispatch $GITHUB_REF_NAME $GITHUB_REPOSITORY" ]] \
        || die "run $run is not a pipeline run on $GITHUB_REF_NAME ($made_by)"
    gh run download "$run" --repo "$GITHUB_REPOSITORY" --name "waiting-run-$issue" --dir "$dir" \
        || die "run $run kept no waiting run for #$issue (kept for 30 days)"
}

restore() {
    local dir="$1" how="$2" state="$1/pipeline-state.md" branch stage
    [[ -f "$state" && -f "$dir/work.bundle" && -f "$dir/durability.db" ]] || die "no waiting run in $dir"
    [[ "$(field status "$state")" == "$how" ]] || die "the status of the kept run is not $how"
    [[ -z "${ISSUE_NUMBER:-}" || "$(field issue "$state")" == "$ISSUE_NUMBER" ]] \
        || die "the kept run is for #$(field issue "$state"), not #$ISSUE_NUMBER"
    branch=$(field branch "$state")
    stage=$(field current_stage "$state")
    [[ "$stage" =~ ^[a-z_]+$ ]] || die "not a stage: $stage"
    git check-ref-format --branch "$branch" >/dev/null || die "not a branch: $branch"
    git fetch --quiet "$dir/work.bundle" "+refs/heads/$branch:refs/heads/$branch" >&2
    git checkout --quiet --force "$branch" >&2
    rm -rf "$ARTIFACTS"
    mkdir -p .claude "$STATE_HOME"
    cp "$state" "$STATE_FILE"
    if [[ -d "$dir/pipeline-artifacts" ]]; then cp -R "$dir/pipeline-artifacts" "$ARTIFACTS"; fi
    if [[ -d "$dir/acceptance" ]]; then rm -rf "$STATE_HOME/acceptance"; cp -R "$dir/acceptance" "$STATE_HOME/acceptance"; fi
    rm -f "$STATE_HOME/durability.db-wal" "$STATE_HOME/durability.db-shm"
    cp "$dir/durability.db" "$STATE_HOME/durability.db"
    printf '%s\n' "$stage"
}

case "${1:-} $#" in
    "save 2") save "$2" ;;
    "fetch 4") fetch "$2" "$3" "$4" ;;
    "restore 2") restore "$2" waiting_approval ;;
    "restore 3") [[ "$3" == "failed" ]] || die "not a way to restore: $3"; restore "$2" failed ;;
    *) echo "usage: waiting-run.sh save <dir> | fetch <run-id> <issue> <dir> | restore <dir> [failed]" >&2; exit 2 ;;
esac
