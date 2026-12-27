#!/usr/bin/env bash
# acceptance-rules.sh — before the acceptance tests are proven red and locked, they are checked
# against the repository's own static rules for test files (#9280). A locked test that breaks them
# (a plain `git push` in a bash suite, no `sw_test_isolate`, no `print_test_results`) can never let
# `bun run check` pass, since nobody may edit it. Sourced by acceptance-second-look.sh.
[[ -n "${_ACCEPTANCE_RULES_LOADED:-}" ]] && return 0
_ACCEPTANCE_RULES_LOADED=1

# _acceptance_size_check MANIFEST — returns 1 and prints why when the test files together are longer than
# SW_ACCEPTANCE_MAX_LINES (ADR-0064). Unset or 0: no limit. It asks once: tests that are long a second
# time need the room, and the attempts that are left are for the other checks.
_acceptance_size_check() {
    local manifest="$1" max="${SW_ACCEPTANCE_MAX_LINES:-0}" total=0 n p
    [[ "$max" =~ ^[1-9][0-9]*$ && -z "${size_asked:-}" ]] || return 0
    while IFS= read -r p; do
        [[ -z "$p" || "$p" == /* || "$p" == -* || "$p" == *..* || ! -f "$PROJECT_ROOT/$p" ]] && continue
        n=$(wc -l < "$PROJECT_ROOT/$p")
        total=$((total + n))
    done < <(jq -r '.tests[]?.path // empty' "$manifest" 2>/dev/null || true)
    [[ "$total" -le "$max" ]] && return 0
    size_asked=1 # local to acceptance_generate
    echo "✗ the test files have ${total} lines; at most ${max} leave room for the change itself."
    echo "  Cover the same criteria in fewer lines: one table of cases, one short helper, no repeated setup."
    return 1
}

# acceptance_size_note — the length limit, for the writer's prompt.
acceptance_size_note() {
    [[ "${SW_ACCEPTANCE_MAX_LINES:-0}" =~ ^[1-9][0-9]*$ ]] || return 0
    printf '\n%s\n%s\n%s' "6. Keep all test files together within ${SW_ACCEPTANCE_MAX_LINES} lines, so that the whole change can stay small:" \
        "   one table of cases instead of a test for each case, one short helper, no repeated setup." \
        "   Only when the criteria cannot be covered in that, use more. Never leave a criterion out."
}

# _acceptance_rules_check MANIFEST — runs SW_ACCEPTANCE_RULES_CMD (found by the pipeline in the trusted
# checkout: the package.json script `arch:tests`) on the manifest's test files. The command is split
# into words and run as an argv in PROJECT_ROOT, never through a shell, with only safe repo-relative
# paths appended. Returns 1 and prints the findings when it reports any (exit 1). No command, or one
# that can't run (any other exit, such as 127 or a timeout), is no objection.
_acceptance_rules_check() {
    local manifest="$1" words=() limit=() p out rc=0
    [[ -n "${SW_ACCEPTANCE_RULES_CMD:-}" ]] || return 0
    read -r -a words <<< "$SW_ACCEPTANCE_RULES_CMD"
    [[ ${#words[@]} -gt 0 ]] || return 0
    while IFS= read -r p; do
        [[ -z "$p" || "$p" == /* || "$p" == -* || "$p" == *..* ]] && continue
        words+=("$p")
    done < <(jq -r '.tests[]?.path // empty' "$manifest" 2>/dev/null || true)
    # macOS has no timeout(1) unless coreutils is installed.
    if command -v timeout >/dev/null 2>&1; then
        limit=(timeout 300)
    elif command -v gtimeout >/dev/null 2>&1; then
        limit=(gtimeout 300)
    fi
    out=$(cd "$PROJECT_ROOT" && ${limit[@]+"${limit[@]}"} "${words[@]}" 2>&1 < /dev/null) || rc=$?
    [[ "$rc" -eq 0 ]] && return 0
    if [[ "$rc" -ne 1 ]]; then
        warn "Acceptance tests: the rules check ${SW_ACCEPTANCE_RULES_CMD} could not run (exit ${rc}); not checked"
        return 0
    fi
    echo "✗ the test files break this repository's own rules for tests; fix every finding:"
    printf '%s\n' "$out" | head -c 4000 | sed 's/^/    /'
    echo ""
    return 1
}

# acceptance_open_note — tells the test writer not to decide what the requirements leave open (ADR-0083).
acceptance_open_note() {
    printf '\n%s' "6. Accept every correct change. Where the requirements leave something open, such as the exact words of" \
        "   a message or the order of a list, check only what they ask for. Where they give a value, check it exactly."
}
