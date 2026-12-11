#!/usr/bin/env bash
# lib/gh-write.sh — F10 fenced GitHub & git-push bridge for bash scripts.
#
# Routes GitHub CLI writes and git pushes through GhGithubWriter in TypeScript so every
# write carries a live SQLite durability FenceToken + IdempotencyKey in SideEffects (F10).

[[ -n "${_SW_GH_WRITE_LOADED:-}" ]] && return 0
_SW_GH_WRITE_LOADED=1

_SW_GH_WRITE_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

_sw_f10_cli() {
    local rel="src/adapters/github/fenced-write-cli.ts"
    if [[ -f "${_SW_GH_WRITE_REPO}/${rel}" ]]; then echo "${_SW_GH_WRITE_REPO}/${rel}"
    elif [[ -n "${SW_F10_REPO_ROOT:-}" && -f "${SW_F10_REPO_ROOT}/${rel}" ]]; then echo "${SW_F10_REPO_ROOT}/${rel}"
    else
        echo "F10: fenced-write-cli.ts not found under ${_SW_GH_WRITE_REPO}" >&2
        return 1
    fi
}

_sw_f10_is_native_bun() {
    [[ -n "$1" && -x "$1" ]] || return 1
    local magic=""
    IFS= read -r -n 2 magic < "$1" 2>/dev/null || true
    [[ "$magic" != "#!" ]]
}

_sw_f10_bun() {
    if [[ -n "${SW_F10_BUN:-}" ]] && _sw_f10_is_native_bun "$SW_F10_BUN"; then
        echo "$SW_F10_BUN"; return 0
    fi
    local cand=""
    while IFS= read -r cand; do
        if _sw_f10_is_native_bun "$cand"; then echo "$cand"; return 0; fi
    done < <(type -ap bun 2>/dev/null || true)
    for cand in /usr/local/bin/bun "${HOME}/.bun/bin/bun" "${HOME}/.local/bin/bun"; do
        if _sw_f10_is_native_bun "$cand"; then echo "$cand"; return 0; fi
    done
    if command -v bun >/dev/null 2>&1; then command -v bun; return 0; fi
    echo "F10: bun is required for fenced GitHub writes" >&2
    return 1
}

# sw_gh_write [--key <k>] [--timeout <secs>] [--stdin] [--] <gh-args...>
sw_gh_write() {
    local bun_bin cli_path opts=()
    bun_bin="$(_sw_f10_bun)" || return 1
    cli_path="$(_sw_f10_cli)" || return 1
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --key|--timeout) opts+=("$1" "$2"); shift 2 ;;
            --stdin) opts+=("$1"); shift ;;
            --) shift; break ;;
            *) break ;;
        esac
    done
    "$bun_bin" "$cli_path" gh-write "${opts[@]+"${opts[@]}"}" -- "$@"
}

# sw_git_push [--key <k>] [--dir <dir>] [--timeout <secs>] [--] <git-push-args...>
sw_git_push() {
    local bun_bin cli_path opts=()
    bun_bin="$(_sw_f10_bun)" || return 1
    cli_path="$(_sw_f10_cli)" || return 1
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --key|--dir|--timeout) opts+=("$1" "$2"); shift 2 ;;
            --) shift; break ;;
            *) break ;;
        esac
    done
    "$bun_bin" "$cli_path" git-push "${opts[@]+"${opts[@]}"}" -- "$@"
}
