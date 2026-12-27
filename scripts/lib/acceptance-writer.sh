#!/usr/bin/env bash
# acceptance-writer.sh — the test writer's model call, and undoing whatever it did besides answering.
# Sourced by acceptance-tests.sh, which owns the settings and helpers used here (ADR-0015).
[[ -n "${_ACCEPTANCE_WRITER_LOADED:-}" ]] && return 0
_ACCEPTANCE_WRITER_LOADED=1

# shellcheck source=lib/claude-usage.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/claude-usage.sh"

# _acceptance_status — the working-tree status without the pipeline's own artifacts: the writer's
# answer is saved there while it runs, so in a repository that does not ignore .claude/ every
# answer would look like an edit.
_acceptance_status() {
    git -C "$PROJECT_ROOT" status --porcelain --untracked-files=all \
        -- . ':(exclude,top).claude/pipeline-artifacts' 2>/dev/null || true
}

# _acceptance_tree_state — HEAD plus the working-tree status, to detect a writer that edits files.
_acceptance_tree_state() {
    git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || echo "none"
    _acceptance_status
}

# _acceptance_undo_writer BEFORE — undo commits and file changes the writer made with its tools.
# Only paths whose status changed are touched, so earlier uncommitted work is left alone.
_acceptance_undo_writer() {
    local before="$1" head line path
    head=$(printf '%s\n' "$before" | head -1)
    if [[ "$head" != "none" && "$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null)" != "$head" ]]; then
        git -C "$PROJECT_ROOT" reset -q --mixed "$head" || return 1
    fi
    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        grep -Fx -- "$line" <<< "$before" >/dev/null && continue
        path="${line:3}"
        [[ "$path" == *" -> "* || "$path" == /* || "$path" == *..* ]] && continue
        if [[ "${line:0:2}" == "??" ]]; then
            rm -f -- "${PROJECT_ROOT}/${path}"
        else
            git -C "$PROJECT_ROOT" checkout -q -- "$path" 2>/dev/null || true
        fi
    done < <(_acceptance_status)
}

# _acceptance_write_answer PROMPT FILE — one test-writer call; the answer goes to FILE. Under patch
# handoff the writer reads and runs in a fresh disposable clone at HEAD, never the trusted checkout;
# whatever it does there is thrown away with the clone.
_acceptance_write_answer() {
    local prompt="$1" out="$2" model timeout_s
    model="${CLAUDE_MODEL:-${MODEL:-sonnet}}"
    [[ -z "$model" || "$model" == "null" ]] && model="sonnet"
    timeout_s=$(_smart_int "timeouts.tdd_generation" 600 2>/dev/null || echo 600)
    if [[ "${SW_PATCH_HANDOFF:-true}" == "false" ]]; then
        _acceptance_run_writer "$PROJECT_ROOT" "$prompt" "$out" "$model" "$timeout_s"
        return
    fi
    local work base rc=0
    base=$(git -C "$PROJECT_ROOT" rev-parse HEAD) || return 1
    work=$(mktemp -d "${TMPDIR:-/tmp}/sw-acceptance.XXXXXX") || return 1
    if handoff_prepare "$PROJECT_ROOT" "$base" "$work/clone"; then
        _acceptance_run_writer "$work/clone" "$prompt" "$out" "$model" "$timeout_s" || rc=$?
    else
        rc=1
    fi
    rm -rf "$work"
    return "$rc"
}

_acceptance_run_writer() {
    local dir="$1" prompt="$2" out="$3" model="$4" timeout_s="$5"
    local raw="${out%.md}.json" rc=0 limit=()
    # macOS has no timeout(1) unless coreutils is installed.
    if command -v timeout >/dev/null 2>&1; then
        limit=(timeout "$timeout_s")
    elif command -v gtimeout >/dev/null 2>&1; then
        limit=(gtimeout "$timeout_s")
    fi
    printf '%s' "$prompt" | (cd "$dir" && "$SW_AGENT_EXEC" ${limit[@]+"${limit[@]}"} claude --print --output-format json --model "$model") \
        > "$raw" 2>/dev/null || rc=$?
    # Only the JSON output reports usage. Anything else (a stub, an auth error) is the answer as is.
    if ! jq -er 'if type == "array" then (map(select(type == "object" and .type == "result")) | last) else . end
                 | .result | strings' "$raw" > "$out" 2>/dev/null; then
        cp "$raw" "$out"
    fi
    parse_claude_usage "$raw" || true
    [[ "$rc" -eq 0 ]] || warn "Acceptance tests: the writer said: $(head -c 300 "$out" | tr '\n' ' ')"
    return "$rc"
}

# _acceptance_format — runs the repository's formatter (SW_ACCEPTANCE_FORMAT_CMD, found by the
# pipeline in the trusted checkout) before the tests are committed and locked. Locked tests come
# back byte for byte, so a formatter run on the build's clone later broke the lock (#9230), and
# tests left unformatted failed the repository's lint in CI. The command is split into words and
# run as an argv, never through a shell. A formatter that fails changes nothing here. Most formatters
# take the whole repository, so the files that are not the tests are put back: left changed, they
# stopped the run later with "trusted checkout has uncommitted changes".
_acceptance_format() {
    local words=() before others
    [[ -n "${SW_ACCEPTANCE_FORMAT_CMD:-}" ]] || return 0
    read -r -a words <<< "$SW_ACCEPTANCE_FORMAT_CMD"
    [[ ${#words[@]} -gt 0 ]] || return 0
    before=$(git -C "$PROJECT_ROOT" diff --name-only) || return 0
    if (cd "$PROJECT_ROOT" && "${words[@]}") >/dev/null 2>&1; then
        info "Formatted the acceptance tests with ${SW_ACCEPTANCE_FORMAT_CMD}"
    else
        warn "${SW_ACCEPTANCE_FORMAT_CMD} failed; the acceptance tests are locked as written"
    fi
    others=$(git -C "$PROJECT_ROOT" diff --name-only | grep -vxF -e "${before:-/}") || true
    [[ -z "$others" ]] || printf '%s\n' "$others" \
        | git -C "$PROJECT_ROOT" checkout -q --pathspec-from-file=-
}

# acceptance_protected_note — the paths only a person may change, for the writer's prompt. A test
# file there is refused before it runs, so the writer hears it before it spends an attempt (#9280).
acceptance_protected_note() {
    [[ -n "${HANDOFF_PROTECTED:-}" ]] || return 0
    printf '\n   Never put a test file under these paths, which only a person may change (glob, * crosses /),'
    printf '\n   even when the code under test lives there; test it from another test directory instead:\n'
    printf '%s\n' "$HANDOFF_PROTECTED" | sed '/^$/d; s/^/   - /'
}
