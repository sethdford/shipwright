#!/usr/bin/env bash
# acceptance-second-look.sh — before the acceptance tests are locked, a second reader looks for tests
# that no correct change can pass (ADR-0054) and for tests that reject some correct changes (ADR-0083).
# Proven red says that a test fails now, not that it can ever pass: one that expects the number 1 where
# the project's ids are texts fails for both reasons, and the builder may not touch it. Sourced by
# acceptance-tests.sh.
[[ -n "${_ACCEPTANCE_SECOND_LOOK_LOADED:-}" ]] && return 0
_ACCEPTANCE_SECOND_LOOK_LOADED=1
# shellcheck source=lib/acceptance-rules.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/acceptance-rules.sh"

# _acceptance_strict_rule — when a test is too strict (ADR-0083), and which tests are right.
_acceptance_strict_rule() {
    cat <<PROMPT
A test is too strict only when it decides something that the requirements leave open, such as the exact
words of a message, the order of a list, a name, or how the code works inside. To report one you must
name another change that a sensible engineer could make, that meets every requirement and fits the
project, and that this test rejects. If you can't name one, the test is right.

A test that fails only because the change is missing is right. So is one that is hard to pass, one that
checks an exact value which follows from the requirements, the plan or the way the project does it
already, and one that you would have written in another way. Do not report those.
PROMPT
}

# _acceptance_look_prompt REQUIREMENTS MANIFEST RED_OUTPUT
_acceptance_look_prompt() {
    local requirements="$1" manifest="$2" red="$3" p
    cat <<PROMPT
You are the second reader of acceptance tests. They were written before the change exists, and they
fail now, as they should. Next they are locked: the engineer who builds the change must make them
pass and may not edit them. Find each test that a correct change could NOT make pass, and each test
that is too strict: it passes with one correct change and fails with another.

Read the code that the tests use: helpers, types, existing routes and functions, test data. Then go
through every test line by line and compare each expected value with what the project really gives.
Look for:
- a wrong type or shape of something that exists already, such as an id 1 where the project has "1";
- test data that can't lead to the expected value, such as too little stock or a sum that is off;
- an expected value that contradicts the requirements, or another behaviour that has to stay;
- a helper, export or file that the project doesn't have and the requirements don't name.
The output below can show it: what was received there comes from the code as it is now.

$(_acceptance_strict_rule)

Requirements:
${requirements}

PROMPT
    while IFS= read -r p; do
        [[ -z "$p" || "$p" == /* || "$p" == *..* ]] && continue
        printf 'Test file %s:\n%s\n\n' "$p" "$(head -c 20000 "$PROJECT_ROOT/$p" 2>/dev/null || true)"
    done < <(jq -r '.tests[]?.path // empty' "$manifest" 2>/dev/null || true)
    cat <<PROMPT
Output of the tests now:
$(printf '%s' "$red" | tail -c 8000)

Do not write, edit or commit anything. For each test that can't pass, say in one or two sentences
which line is wrong, what the project gives there, and where you saw that. For each test that is too
strict, say which line, then write a line that starts with ALSO CORRECT: and names the other change, and
then what the test should check instead so that it still fails without the change.
Then end with exactly one line: TESTS: WRONG when at least one test can't pass, or else TESTS: STRICT
when at least one is too strict, or else TESTS: FAIR.
PROMPT
}

# _acceptance_second_look MANIFEST REQUIREMENTS RED_OUTPUT — returns 1 and prints why when a test can't
# be passed or is too strict. It can only send tests back to their writer. No answer, an unclear one, or
# "too strict" without the other correct change is no objection.
_acceptance_second_look() {
    local manifest="$1" requirements="$2" red="$3"
    local answer="${ARTIFACTS_DIR}/acceptance-second-look.md" last
    [[ "${SW_ACCEPTANCE_SECOND_LOOK:-on}" == "off" ]] && return 0
    _acceptance_write_answer "$(_acceptance_look_prompt "$requirements" "$manifest" "$red")" "$answer" || return 0
    last=$(grep -v '^[[:space:]]*$' "$answer" 2>/dev/null | tail -1 | tr -d '*`[:space:]' || true)
    case "$last" in
        TESTS:WRONG) echo "✗ a second reader says that no correct change can pass these tests:" ;;
        TESTS:STRICT)
            grep -qE 'ALSO CORRECT:[*[:space:]]*[^*[:space:]]' "$answer" || return 0
            echo "✗ a second reader says that these tests reject a correct change. Loosen only the lines it"
            echo "  names, keep every criterion, and keep each test failing while the change is missing:"
            ;;
        *) return 0 ;;
    esac
    head -c 4000 "$answer" | sed 's/^/    /'
    echo ""
    return 1
}

# acceptance_attempts_file — one line per failed attempt at writing the tests, so a run that locks
# none can say why even when no attempt got as far as proving tests red.
acceptance_attempts_file() { echo "${ARTIFACTS_DIR}/acceptance-attempts.log"; }

# _acceptance_miss ATTEMPT WHAT [WHY] — warns that an attempt failed and records it with its cause.
_acceptance_miss() {
    local what="${2#:}" why="${3:-}"
    why="${why%%$'\n'*}"
    why="${why:0:300}"
    warn "Acceptance tests${2} (attempt ${1})${why:+: $why}"
    printf 'attempt %s: %s%s\n' "$1" "${what# }" "${why:+: $why}" >>"$(acceptance_attempts_file)"
}

# acceptance_failure_detail — why no test was locked: each attempt this run, then the last proof.
acceptance_failure_detail() {
    head -c 1500 "$(acceptance_attempts_file)" 2>/dev/null || true
    head -c 2500 "${ARTIFACTS_DIR}/acceptance-red.log" 2>/dev/null || true
}

# _acceptance_prove_and_lock MANIFEST TEST_CMD COMMAND_JSON [REQUIREMENTS] — check the tests against
# the repository's rules for tests, prove them red, let a second reader object when REQUIREMENTS are
# given, then lock them. Writes why not to acceptance-red.log and returns non-zero when a step fails.
# Not for a subshell: the second reader's cost would be lost.
_acceptance_prove_and_lock() {
    local manifest="$1" test_cmd="$2" cmd_json="$3" requirements="${4:-}" out rc=0
    local log="${ARTIFACTS_DIR}/acceptance-red.log"
    local args=(verify-red --manifest "$manifest" --test-cmd "$test_cmd")
    _acceptance_rules_check "$manifest" > "$log" || return 1
    # Tests that are only long are kept on the last attempt: a long pull request is better than none.
    [[ -z "$requirements" ]] || _acceptance_size_check "$manifest" > "$log" || return 1
    [[ -n "$cmd_json" ]] && args+=(--command "$cmd_json")
    out=$(_acceptance_sandboxed "${args[@]}" 2>&1) || rc=$?
    if [[ "$rc" -eq 0 && -n "$requirements" ]]; then
        _acceptance_second_look "$manifest" "$requirements" "$out" > "$log" || return 1
    fi
    if [[ "$rc" -eq 0 ]]; then
        out=$(_acceptance_commit_and_lock "$manifest" "$test_cmd" 2>&1) || rc=$?
    fi
    printf '%s\n' "$out" > "$log"
    return "$rc"
}
