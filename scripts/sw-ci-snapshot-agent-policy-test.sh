#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  agent policy snapshot test — the fetch never grafts a full clone          ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Hermetic: a local bare "origin", no network. Regression for the #8807 proof run: `fetch --depth=1` on the
# pipeline job's full clone made origin/main a parentless graft once main had moved, so the pr stage's rebase
# replayed all history ("CONFLICT (add/add)") and no PR was opened.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "CI: agent policy snapshot Tests"
setup_test_env "ci-snapshot-agent-policy"
trap 'cleanup_test_env; sw_test_teardown' EXIT

SNAPSHOT="$SCRIPT_DIR/ci/snapshot-agent-policy.sh"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

commit_file() { # repo path content
    mkdir -p "$(dirname "$1/$2")"
    printf '%s\n' "$3" > "$1/$2"
    git -C "$1" add -- "$2"
    git -C "$1" commit -q -m "$2: $3"
}

UP="$TEST_TEMP_DIR/up"
git init -q -b main "$UP"
commit_file "$UP" config/agent-permissions.json '{"permissions":{"deny":[]}}'
commit_file "$UP" config/models.json '{}'
commit_file "$UP" README.md one

run_snapshot() { # checkout
    mkdir -p "$TEST_TEMP_DIR/runner-temp"
    : > "$TEST_TEMP_DIR/github-env"
    rm -f "$TEST_TEMP_DIR/runner-temp/"*.json
    (cd "$1" && RUNNER_TEMP="$TEST_TEMP_DIR/runner-temp" GITHUB_ENV="$TEST_TEMP_DIR/github-env" \
        bash "$SNAPSHOT" >/dev/null 2>&1)
}

print_test_section "full clone, main moved since checkout (the pipeline job)"
FULL="$TEST_TEMP_DIR/full"
git clone -q "$UP" "$FULL"
commit_file "$UP" README.md two
assert_eq "the snapshot script succeeds" "0" "$(run_snapshot "$FULL" && echo 0 || echo $?)"
assert_eq "the checkout stays a full clone" "false" "$(git -C "$FULL" rev-parse --is-shallow-repository)"
assert_eq "origin/main is the moved tip" "$(git -C "$UP" rev-parse HEAD)" "$(git -C "$FULL" rev-parse origin/main)"
assert_eq "HEAD and origin/main share history" "$(git -C "$UP" rev-parse HEAD~1)" \
    "$(git -C "$FULL" merge-base HEAD origin/main || echo none)"
assert_eq "origin/main is one commit ahead of HEAD" "1" "$(git -C "$FULL" rev-list --count HEAD..origin/main)"
assert_eq "the policy snapshot was written" "yes" \
    "$([[ -s "$TEST_TEMP_DIR/runner-temp/agent-permissions.json" ]] && echo yes || echo no)"

print_test_section "shallow clone (the triage job) stays shallow"
SHALLOW="$TEST_TEMP_DIR/shallow"
git clone -q --depth=1 "file://$UP" "$SHALLOW"
assert_eq "the snapshot script succeeds on a shallow clone" "0" "$(run_snapshot "$SHALLOW" && echo 0 || echo $?)"
assert_eq "the shallow clone is not deepened" "1" "$(git -C "$SHALLOW" rev-list --count HEAD)"

print_test_section "non-main default branch via origin/HEAD and SW_DEFAULT_BRANCH (#8677)"
TRUNK_UP="$TEST_TEMP_DIR/trunk-up"
git init -q -b trunk "$TRUNK_UP"
commit_file "$TRUNK_UP" config/agent-permissions.json '{"permissions":{"deny":[]}}'
commit_file "$TRUNK_UP" config/models.json '{}'
TRUNK_CLONE="$TEST_TEMP_DIR/trunk-clone"
git clone -q "$TRUNK_UP" "$TRUNK_CLONE"
assert_eq "snapshot succeeds on non-main default branch (origin/HEAD)" "0" "$(run_snapshot "$TRUNK_CLONE" && echo 0 || echo $?)"
assert_eq "snapshot succeeds with explicit SW_DEFAULT_BRANCH" "0" "$(SW_DEFAULT_BRANCH=trunk run_snapshot "$TRUNK_CLONE" && echo 0 || echo $?)"

print_test_results
