#!/usr/bin/env bash
# The fast TypeScript unit tests, and those that hold the commands to their help and their docs. A run's own test
# command is this folder's suites, so without this one a run heard of a failing unit test only from the checks of
# its pull request, and a repair there starts all checks again (ADR-0092). The other tests need sockets, provers or
# most of a minute, and stay in `bun run test:ts`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
cd "$SCRIPT_DIR/.."

TESTS=(
    ./src/contexts ./src/cli ./src/shared
    ./tools/assurance/flags-contract.test.ts ./tools/assurance/docs-flags.test.ts ./tools/docs
)

rc=0
out=$(bun test "${TESTS[@]}" 2>&1) || rc=$?
if [[ "$rc" -eq 0 ]]; then
    assert_pass "the TypeScript unit tests: $(sed -n 's/^ *\([0-9][0-9]*\) pass$/\1/p' <<<"$out") pass"
else
    # Without its duration a name is the same in every run, so the test gate can tell an old failure from a new one.
    # At most 100 names, because the count of failures becomes the exit status.
    while IFS= read -r name; do
        [[ -n "$name" ]] && assert_fail "$name"
    done < <(sed -n 's/^(fail) //p' <<<"$out" | sed 's/ \[[0-9.]*m\{0,1\}s\]$//' | head -n 100)
    [[ "$FAIL" -gt 0 ]] || assert_fail "bun test stopped with exit status $rc"
    grep -vE '^\(pass\)' <<<"$out" | tail -n 80
fi
print_test_results
