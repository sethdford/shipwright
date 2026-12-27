#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  scripts/ci/waiting-run.sh test — a waiting run outlives its CI machine    ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Hermetic: `gh` is a stand-in; the whole trip with a real pipeline is `bun run factory:carry`.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "CI: waiting-run Tests"

setup_test_env "ci-waiting-run"
trap 'cleanup_test_env; sw_test_teardown' EXIT

KEEPER="$SCRIPT_DIR/ci/waiting-run.sh"
T="$TEST_TEMP_DIR/trip"
mkdir -p "$T"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

state() {
    printf -- '---\nrun_id: "pipeline-1"\nstatus: %s\nissue: "7"\nbranch: "%s"\ncurrent_stage: %s\n---\n' "$1" "$2" "$3"
}

# The first machine: a run that built its change and waits before the review.
git init --quiet -b main "$T/one"
cd "$T/one"
git commit --quiet --allow-empty -m base
git clone --quiet "$T/one" "$T/two"
git checkout --quiet -b feat/seven
echo work > work.txt
git add work.txt
git commit --quiet -m work
export SW_STATE_HOME="$T/home-one"
mkdir -p .claude/pipeline-artifacts "$SW_STATE_HOME/keys" "$SW_STATE_HOME/acceptance/a"
echo plan > .claude/pipeline-artifacts/plan.md
echo lock > "$SW_STATE_HOME/acceptance/a/acceptance-lock.json"
echo secret > "$SW_STATE_HOME/keys/receipts.priv.pem"
sqlite3 "$SW_STATE_HOME/durability.db" "create table t(x); insert into t values('journal')"

print_test_section "save"
state running feat/seven build > .claude/pipeline-state.md
"$KEEPER" save "$T/none" >/dev/null
assert_eq "a run that does not wait is not kept" "no" "$([[ -e "$T/none" ]] && echo yes || echo no)"
failed_at() { state failed feat/seven "$1" | sed "s/^---\$/stages:\n  pr: $2\n---/" ; }
failed_at pr failed > .claude/pipeline-state.md
"$KEEPER" save "$T/none" >/dev/null
assert_eq "a run that failed before its pull request is not kept" "no" "$([[ -e "$T/none" ]] && echo yes || echo no)"
failed_at steward complete > .claude/pipeline-state.md
"$KEEPER" save "$T/failed" >/dev/null
assert_eq "a run that failed after it is kept" "yes" "$([[ -f "$T/failed/work.bundle" ]] && echo yes || echo no)"
state waiting_approval feat/seven review > .claude/pipeline-state.md
"$KEEPER" save "$T/kept" >/dev/null
assert_eq "the signing key stays on the machine" "0" "$(find "$T/kept" -name '*.pem' | wc -l | tr -d ' ')"

print_test_section "restore"
cd "$T/two"
export SW_STATE_HOME="$T/home-two"
rc=0; ISSUE_NUMBER=8 "$KEEPER" restore "$T/kept" >/dev/null 2>&1 || rc=$?
assert_eq "the run of another issue is refused" "1" "$rc"
rc=0; "$KEEPER" restore "$T/failed" >/dev/null 2>&1 || rc=$?
assert_eq "a failed run is no run to approve" "1" "$rc"
rc=0; "$KEEPER" restore "$T/kept" failed >/dev/null 2>&1 || rc=$?
assert_eq "a retry does not take up a run that waits for a person" "1" "$rc"
assert_eq "a retry goes on where the run failed" "steward" "$("$KEEPER" restore "$T/failed" failed 2>/dev/null)"
git checkout --quiet main
assert_eq "prints the stage where it waits" "review" "$(ISSUE_NUMBER=7 "$KEEPER" restore "$T/kept" 2>/dev/null)"
assert_eq "the change is back, on its branch" "feat/seven work" "$(git branch --show-current) $(cat work.txt)"
assert_eq "so are the journal, the locks and the plan" "journal lock plan" \
    "$(sqlite3 "$SW_STATE_HOME/durability.db" 'select x from t') $(cat "$SW_STATE_HOME/acceptance/a/acceptance-lock.json") $(cat .claude/pipeline-artifacts/plan.md)"
state waiting_approval feat/seven 'x; rm -rf /' > "$T/kept/pipeline-state.md"
rc=0; "$KEEPER" restore "$T/kept" >/dev/null 2>&1 || rc=$?
assert_eq "a stage that is not a name is refused" "1" "$rc"

print_test_section "fetch"
export GITHUB_REPOSITORY=o/r GITHUB_REF_NAME=main
GOOD=".github/workflows/shipwright-pipeline.yml workflow_dispatch main o/r"
fetch_from() {
    mkdir -p "$T/bin"
    printf '#!/usr/bin/env bash\ncase "$1" in api) echo "%s" ;; run) echo "$*" > "%s" ;; esac\n' "$1" "$T/asked" > "$T/bin/gh"
    chmod +x "$T/bin/gh"
    rm -f "$T/asked"
    PATH="$T/bin:$PATH" "$KEEPER" fetch "$2" 7 "$T/in" 2>/dev/null || return $?
}
rc=0; fetch_from "$GOOD" 51 || rc=$?
assert_eq "a pipeline run on this branch is taken up" "0 run download 51 --repo o/r --name waiting-run-7 --dir $T/in" "$rc $(cat "$T/asked")"
for other in \
    ".github/workflows/test.yml workflow_dispatch main o/r" \
    ".github/workflows/shipwright-pipeline.yml pull_request main o/r" \
    ".github/workflows/shipwright-pipeline.yml workflow_dispatch evil o/r" \
    ".github/workflows/shipwright-pipeline.yml workflow_dispatch main fork/r"; do
    rc=0; fetch_from "$other" 51 || rc=$?
    assert_eq "not taken up: $other" "1 no" "$rc $([[ -e "$T/asked" ]] && echo yes || echo no)"
done
rc=0; fetch_from "$GOOD" "51;id" || rc=$?
assert_eq "a run id is a number" "1" "$rc"

cd "$SCRIPT_DIR"
print_test_results
