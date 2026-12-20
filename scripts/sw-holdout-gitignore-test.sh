#!/usr/bin/env bash
# Acceptance tests: holdout_seal must not edit the tracked .gitignore (#8803).
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$SCRIPT_DIR/lib/test-holdout.sh"
# shellcheck source=lib/test-isolate.sh
source "$SCRIPT_DIR/lib/test-isolate.sh"
sw_test_isolate

PASS=0
FAIL=0
TMP="$(mktemp -d "${TMPDIR:-/tmp}/sw-holdout-gi.XXXXXX")"
trap 'rm -rf "$TMP"; sw_test_teardown' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com
export GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

ok()   { PASS=$((PASS + 1)); echo "  PASS: $1"; }
bad()  { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }
check() { # check <title> <cmd...>
    local title="$1"; shift
    if "$@" >/dev/null 2>&1; then ok "$title"; else bad "$title"; fi
}

# make_repo <dir> <gitignore-content or NONE>
make_repo() {
    local d="$1" gi="$2"
    mkdir -p "$d/tests"
    git init -q -b main "$d"
    printf 'test("a",()=>{});\n' > "$d/tests/a.test.js"
    printf 'test("b",()=>{});\n' > "$d/tests/b.test.js"
    if [[ "$gi" != "NONE" ]]; then printf '%s\n' "$gi" > "$d/.gitignore"; fi
    git -C "$d" add -A
    git -C "$d" commit -q -m init
}

# seal_in <dir>: runs holdout_seal "." in dir; sets SEAL_RC
seal_in() {
    local d="$1"
    SEAL_OUT=$(
        cd "$d" || exit 99
        HOLDOUT_DIR=".claude/test-holdout"
        # shellcheck disable=SC1090
        source "$LIB"
        HOLDOUT_SEALED_TESTS="./tests/b.test.js"
        HOLDOUT_TOTAL=2; HOLDOUT_VISIBLE_COUNT=1
        holdout_seal "." 2>&1
    ) && SEAL_RC=0 || SEAL_RC=$?
}

echo "AC-1: .gitignore unchanged"
for content in "node_modules/" $'dist/\n*.log\n.env'; do
    R="$TMP/r1-$RANDOM"
    make_repo "$R" "$content"
    cp "$R/.gitignore" "$TMP/gi.before"
    seal_in "$R"
    check "AC-1: seal succeeds (rc=$SEAL_RC)" test "$SEAL_RC" -eq 0
    check "AC-1: .gitignore byte-identical" cmp -s "$TMP/gi.before" "$R/.gitignore"
    st=$(git -C "$R" status --porcelain -- .gitignore)
    check "AC-1: git sees no .gitignore change" test -z "$st"
    check "AC-1: no tracked modifications" git -C "$R" diff --quiet HEAD
done

echo "AC-2: sealed dir hidden, entry recorded once"
R="$TMP/r2"
make_repo "$R" "node_modules/"
cp "$R/.gitignore" "$TMP/gi.before"
seal_in "$R"
seal_in "$R"
check "AC-2: sealed file exists" test -f "$R/.claude/test-holdout/.sealed/tests/b.test.js"
check "AC-2: .gitignore untouched after two seals" cmp -s "$TMP/gi.before" "$R/.gitignore"
check "AC-2: check-ignore matches sealed file" \
    git -C "$R" check-ignore -q .claude/test-holdout/.sealed/tests/b.test.js
leak=$(git -C "$R" status --porcelain --untracked-files=all | grep '\.sealed/' || true)
check "AC-2: status lists nothing under .sealed/" test -z "$leak"
excl=$(git -C "$R" rev-parse --git-path info/exclude)
case "$excl" in /*) ;; *) excl="$R/$excl" ;; esac
n=$(grep -c 'test-holdout/.sealed' "$excl" 2>/dev/null || true)
check "AC-2: info/exclude has the entry exactly once (got ${n:-0})" test "${n:-0}" -eq 1

echo "AC-3: linked worktree"
R="$TMP/r3"
make_repo "$R" "node_modules/"
W="$TMP/r3-wt"
git -C "$R" worktree add -q -b wt "$W"
cp "$W/.gitignore" "$TMP/gi.before"
seal_in "$W"
check "AC-3: seal in worktree succeeds (rc=$SEAL_RC)" test "$SEAL_RC" -eq 0
check "AC-3: worktree .gitignore unchanged" cmp -s "$TMP/gi.before" "$W/.gitignore"
check "AC-3: worktree has no tracked changes" git -C "$W" diff --quiet HEAD
check "AC-3: sealed file ignored in worktree" \
    git -C "$W" check-ignore -q .claude/test-holdout/.sealed/tests/b.test.js
leak=$(git -C "$W" status --porcelain --untracked-files=all | grep '\.sealed/' || true)
check "AC-3: worktree status lists nothing under .sealed/" test -z "$leak"

echo "AC-4: non-git project"
P="$TMP/plain"
mkdir -p "$P/tests"
printf 'x\n' > "$P/tests/b.test.js"
seal_in "$P"
check "AC-4: seal succeeds outside git (rc=$SEAL_RC)" test "$SEAL_RC" -eq 0
check "AC-4: no .gitignore created" test ! -e "$P/.gitignore"
check "AC-4: sealed copy written" test -f "$P/.claude/test-holdout/.sealed/tests/b.test.js"

echo
echo "Passed: $PASS  Failed: $FAIL"
TOTAL=$((PASS + FAIL))
if [[ "$FAIL" -eq 0 ]]; then
    echo "  All $TOTAL tests passed"
else
    echo "  $FAIL of $TOTAL tests failed"
    exit 1
fi
