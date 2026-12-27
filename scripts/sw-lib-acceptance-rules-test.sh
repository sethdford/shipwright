#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright lib/acceptance-rules test — tests obey the repo's own rules   ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Acceptance tests are checked against the repository's own rules for test files (SW_ACCEPTANCE_RULES_CMD)
# before they are verified red and locked (#9280). Uses a fake `sw`, a fake writer and a fake rules check.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

REAL_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$REAL_SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Lib: acceptance rules check Tests"

setup_test_env "sw-lib-acceptance-rules-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT

FAKE="$TEST_TEMP_DIR/fake"
REPO="$TEST_TEMP_DIR/repo"
mkdir -p "$FAKE" "$REPO/src"

cat > "$FAKE/sw" <<'SW'
#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
shift
sub="$1"; shift
echo "$sub $*" >> "$dir/calls.log"
arg() { local want="$1"; shift; while [[ $# -gt 0 ]]; do [[ "$1" == "$want" ]] && { echo "$2"; return; }; shift; done; }
case "$sub" in
    materialize)
        answer=$(arg --answer "$@"); manifest=$(arg --manifest "$@"); root=$(arg --root "$@")
        mkdir -p "$root/tests"
        if grep -q PUSH "$answer"; then
            printf '#!/usr/bin/env bash\ngit push origin main\n' > "$root/tests/feature.test.sh"
        elif grep -q LONG "$answer"; then
            printf 'echo %s\n' 1 2 3 4 5 6 7 8 9 > "$root/tests/feature.test.sh"
        else
            printf '#!/usr/bin/env bash\necho fine\n' > "$root/tests/feature.test.sh"
        fi
        echo '{"criteria":[{"id":"AC-1","text":"works"}],"tests":[{"path":"tests/feature.test.sh","criteria":["AC-1"]}]}' > "$manifest"
        echo "✓ wrote tests/feature.test.sh" ;;
    verify-red) exit 0 ;;
    lock)
        lock=$(arg --lock "$@"); mkdir -p "$(dirname "$lock")"
        echo '{"version":1,"commit":"0123456789abcdef0123456789abcdef01234567","criteria":[{"id":"AC-1","text":"works"}],"tests":[{"path":"tests/feature.test.sh","blob":"x","criteria":["AC-1"]}]}' > "$lock"
        echo "✓ locked" ;;
    verify-green) echo "✓ acceptance tests pass" ;;
esac
SW
cat > "$FAKE/agent-exec.sh" <<'AGENT'
#!/usr/bin/env bash
dir="$(cd "$(dirname "$0")" && pwd)"
prompt=$(cat)
if [[ "$prompt" == *"second reader of acceptance tests"* ]]; then
    jq -nc '{type:"result",result:"fine\n\nTESTS: FAIR",total_cost_usd:0,usage:{input_tokens:1,output_tokens:1}}'
    exit 0
fi
printf '%s' "$prompt" >> "$dir/prompts.log"
printf '%s' "$prompt" > "$dir/last-prompt.txt"
answer=$(head -1 "$dir/answers" 2>/dev/null || echo GOOD)
tail -n +2 "$dir/answers" > "$dir/answers.next" 2>/dev/null || true; mv "$dir/answers.next" "$dir/answers" 2>/dev/null || true
echo "$answer"
AGENT
# Fake rules check: refuses any file with a plain `git push`, like the repo's F10 rule. Exit code
# from $FAKE/rules-rc when present (e.g. 127 for "could not run").
cat > "$FAKE/rules" <<'RULES'
#!/usr/bin/env bash
dir="$(cd "$(dirname "$0")" && pwd)"
pwd > "$dir/rules-cwd"
printf '%s\n' "$*" >> "$dir/rules-calls.log"
[[ -f "$dir/rules-rc" ]] && exit "$(cat "$dir/rules-rc")"
rc=0
for f in "$@"; do
    case "$f" in --*) continue ;; esac
    if [[ -f "$f" ]] && grep -q 'git push' "$f"; then
        echo "$f:2 F10-bash-github-writes: plain git push in a test suite"
        rc=1
    fi
done
exit "$rc"
RULES
chmod +x "$FAKE/sw" "$FAKE/agent-exec.sh" "$FAKE/rules"

git -C "$REPO" init -q
echo 'echo app' > "$REPO/src/app.sh"
git -C "$REPO" -c user.name=t -c user.email=t@e add -A
git -C "$REPO" -c user.name=t -c user.email=t@e commit -qm init
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@e GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@e

info() { :; }; success() { :; }; warn() { :; }; error() { :; }
emit_event() { :; }
_smart_int() { echo "$2"; }
detect_test_cmd() { echo "bash run-tests.sh"; }

SCRIPT_DIR="$FAKE"
PROJECT_ROOT="$REPO"
ARTIFACTS_DIR="$TEST_TEMP_DIR/artifacts"
PIPELINE_CONFIG=""
GOAL="Add a feature"
ISSUE_BODY="It should work"
ISSUE_NUMBER=42
export SHIPWRIGHT_STATE_DIR="$TEST_TEMP_DIR/state"
mkdir -p "$ARTIFACTS_DIR"
source "$REAL_SCRIPT_DIR/lib/acceptance-tests.sh"
SW_AGENT_EXEC="$FAKE/agent-exec.sh"
unset SW_ACCEPTANCE_RULES_CMD || true

reset_fakes() {
    rm -f "$FAKE"/calls.log "$FAKE"/answers "$FAKE"/prompts.log "$FAKE"/last-prompt.txt \
        "$FAKE"/rules-calls.log "$FAKE"/rules-cwd "$FAKE"/rules-rc "$ARTIFACTS_DIR"/acceptance*
    rm -rf "$SHIPWRIGHT_STATE_DIR/acceptance" "$REPO/tests"
    git -C "$REPO" reset -q --hard "$(git -C "$REPO" rev-list --max-parents=0 HEAD)"
}
count_calls() { grep -c "^$1 " "$FAKE/calls.log" 2>/dev/null || true; }

echo ""
echo -e "${DIM}  the repository defines the check${RESET}"
has_script=$(jq -r '.scripts["arch:tests"] // empty' "$REAL_SCRIPT_DIR/../package.json")
assert_contains "AC-1: package.json has an arch:tests script" "$has_script" "test-rules"

echo ""
echo -e "${DIM}  AC-2: plain git push refused, then a clean test locked${RESET}"
reset_fakes
printf 'PUSH\nGOOD\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_RULES_CMD="$FAKE/rules --strict" acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "AC-2: the second attempt is locked" "0" "$rc"
assert_eq "AC-2: the writer was asked twice" "2" "$(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"
assert_contains "AC-2: the findings reach the writer's next prompt" "$(cat "$FAKE/last-prompt.txt")" "F10-bash-github-writes"
assert_eq "AC-2: verify-red ran only on the clean attempt" "1" "$(count_calls verify-red)"
assert_eq "AC-2: one lock" "1" "$(count_calls lock)"
assert_eq "AC-2: the locked commit has no plain git push" "0" "$(git -C "$REPO" show HEAD:tests/feature.test.sh | grep -c 'git push' || true)"
assert_contains "AC-1: the rules check got its own words as argv" "$(cat "$FAKE/rules-calls.log")" "--strict"
assert_contains "AC-1: the rules check got the manifest's test path" "$(cat "$FAKE/rules-calls.log")" "tests/feature.test.sh"
assert_eq "AC-1: the rules check ran in the checkout" "$(cd "$REPO" && pwd -P)" "$(cd "$(cat "$FAKE/rules-cwd")" && pwd -P)"

echo ""
echo -e "${DIM}  AC-2: a clean test is locked on the first try${RESET}"
reset_fakes
rc=0; SW_ACCEPTANCE_RULES_CMD="$FAKE/rules" acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "AC-2: locked" "0" "$rc"
assert_eq "AC-2: one writer attempt" "1" "$(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"
assert_eq "AC-2: verify-red ran" "1" "$(count_calls verify-red)"

echo ""
echo -e "${DIM}  AC-2: every attempt breaks the rules, so nothing is locked${RESET}"
reset_fakes
printf 'PUSH\nPUSH\nPUSH\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_RULES_CMD="$FAKE/rules" acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "AC-2: fails" "1" "$rc"
assert_eq "AC-2: verify-red never ran" "0" "$(count_calls verify-red)"
assert_eq "AC-2: nothing was locked" "0" "$(count_calls lock)"
assert_file_not_exists "AC-2: no lock file" "$(acceptance_lock_file)"
assert_file_not_exists "AC-2: the refused test is removed" "$REPO/tests/feature.test.sh"

echo ""
echo -e "${DIM}  AC-3: no rules check, nothing changes${RESET}"
reset_fakes
printf 'PUSH\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_RULES_CMD="" acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "AC-3: locked as before" "0" "$rc"
assert_eq "AC-3: the rules command never ran" "no" "$([[ -f "$FAKE/rules-calls.log" ]] && echo yes || echo no)"
assert_eq "AC-3: one writer attempt" "1" "$(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"

echo ""
echo -e "${DIM}  AC-3: a rules check that cannot run does not block${RESET}"
reset_fakes
printf 'PUSH\n' > "$FAKE/answers"
echo 127 > "$FAKE/rules-rc"
rc=0; SW_ACCEPTANCE_RULES_CMD="$FAKE/rules" acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "AC-3: locked although the check could not run" "0" "$rc"
assert_eq "AC-3: the check was tried" "yes" "$([[ -f "$FAKE/rules-calls.log" ]] && echo yes || echo no)"
assert_eq "AC-3: one lock" "1" "$(count_calls lock)"

echo ""
echo -e "${DIM}  long tests go back once, but are better than none (ADR-0064)${RESET}"
reset_fakes
printf 'LONG\nGOOD\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_MAX_LINES=5 acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "size: locked" "0" "$rc"
assert_eq "size: the writer was asked twice" "2" "$(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"
assert_contains "size: the first prompt names the limit" "$(cat "$FAKE/prompts.log")" "within 5 lines"
assert_contains "size: the writer hears both numbers" "$(cat "$FAKE/last-prompt.txt")" "have 9 lines; at most 5"
assert_eq "size: the short test was locked" "2" "$(git -C "$REPO" show HEAD:tests/feature.test.sh | wc -l | tr -d ' ')"

reset_fakes
printf 'LONG\nLONG\nGOOD\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_MAX_LINES=5 acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "size: a test that stays long is locked on the second attempt" "0 1 2" "$rc $(count_calls lock) $(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"

reset_fakes
printf 'LONG\n' > "$FAKE/answers"
rc=0; SW_ACCEPTANCE_MAX_LINES=0 acceptance_generate "bash run-tests.sh" || rc=$?
assert_eq "size: no limit without a number" "0 1" "$rc $(grep -c 'Add a feature' "$FAKE/prompts.log" || true)"

print_test_results
