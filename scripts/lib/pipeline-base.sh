#!/usr/bin/env bash
# pipeline-base.sh — the pipeline's base record (#8671, #8662, #8706).
#
# Records the commit the test stage judges against (base), the origin URL it proved the base against,
# and a fingerprint of node_modules. Fresh starts create a record only when HEAD is the fork point of
# the remote's base branch. Resumes reload the worktree's record from disk and fail closed if invalid.
# Within one process, pipeline_base_init stores base, node_modules fingerprint, and push URL in
# readonly shell variables. Residual same-UID threats across processes are tracked in #8706.
#
# Interface: pipeline_base_init, pipeline_base_start_or_refuse, pipeline_base_record, pipeline_base_get,
# pipeline_base_get_field, pipeline_base_nm_unchanged_now, pipeline_base_release, pipeline_base_repin.

[[ -n "${_PIPELINE_BASE_LOADED:-}" ]] && return 0
_PIPELINE_BASE_LOADED=1

# shellcheck source=lib/pipeline-base-proof.sh
source "$(dirname "${BASH_SOURCE[0]}")/pipeline-base-proof.sh"

_PIPELINE_BASE_TTL_DAYS=14

_pipeline_base_home() { printf '%s' "${SHIPWRIGHT_HOME:-$HOME/.shipwright}"; }
_pipeline_base_root() { printf '%s/pipeline-base' "$(_pipeline_base_home)"; }

_pipeline_base_valid_id() {
    [[ -n "$1" && "$1" =~ ^[A-Za-z0-9._-]+$ && "$1" != "." && "$1" != ".." ]]
}

_pipeline_base_stat() { stat -c "$2" "$1" 2>/dev/null || stat -f "$3" "$1" 2>/dev/null; }

_pipeline_base_secure() {
    local path="$1" kind="$2" want owner mode
    [[ ! -L "$path" ]] || return 1
    if [[ "$kind" == dir ]]; then [[ -d "$path" ]] || return 1; want=700; else [[ -f "$path" ]] || return 1; want=600; fi
    owner="$(_pipeline_base_stat "$path" %u %u)" || return 1
    mode="$(_pipeline_base_stat "$path" %a %Lp)" || return 1
    [[ "$owner" == "$(id -u)" && "$mode" == "$want" ]]
}

_pipeline_base_home_ok() {
    local home owner mode g o
    home="$(_pipeline_base_home)"
    [[ ! -L "$home" ]] || return 1
    if [[ ! -e "$home" ]]; then (umask 077 && mkdir -p "$home") || return 1; fi
    [[ -d "$home" ]] || return 1
    owner="$(_pipeline_base_stat "$home" %u %u)" || return 1
    mode="$(_pipeline_base_stat "$home" %a %Lp)" || return 1
    [[ "$owner" == "$(id -u)" ]] || return 1
    g="${mode: -2:1}"; o="${mode: -1}"
    (( (g & 2) == 0 && (o & 2) == 0 ))
}

_pipeline_base_ensure_dir() {
    [[ ! -L "$1" ]] || return 1
    if [[ ! -e "$1" ]]; then (umask 077 && mkdir "$1") || return 1; fi
    _pipeline_base_secure "$1" dir
}

_pipeline_base_repo_key() {
    local common
    common="$(cd "$1" 2>/dev/null && git rev-parse --git-common-dir 2>/dev/null)" || return 1
    common="$(cd "$1" && cd "$common" && pwd -P)" || return 1
    printf '%s' "$common" | cksum | awk '{ print $1 }'
}

_pipeline_base_dir() {
    local key
    key="$(_pipeline_base_repo_key "$1")" || return 1
    printf '%s/%s' "$(_pipeline_base_root)" "$key"
}

_pipeline_base_prepare() {
    local dir
    _pipeline_base_home_ok || return 1
    dir="$(_pipeline_base_dir "$1")" || return 1
    _pipeline_base_ensure_dir "$(_pipeline_base_root)" || return 1
    _pipeline_base_ensure_dir "$dir" || return 1
    printf '%s' "$dir"
}

_pipeline_base_top() {
    local top
    top="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || return 1
    [[ -n "$top" ]] || return 1
    (cd "$top" && pwd -P)
}

_pipeline_base_pointer() {
    local dir top wkey
    dir="$(_pipeline_base_dir "$1")" || return 1
    top="$(_pipeline_base_top "$1")" || return 1
    wkey="$(printf '%s' "$top" | cksum | awk '{ print $1 }')"
    printf '%s/%s.run' "$dir" "$wkey"
}

_pipeline_base_load() {
    local repo="$1" id="$2" field="$3" dir file common top base
    _pipeline_base_valid_id "$id" || return 1
    case "$field" in base|remote|push_url|branch|nm) ;; *) return 1 ;; esac
    _pipeline_base_home_ok || return 1
    dir="$(_pipeline_base_dir "$repo")" || return 1
    file="$dir/$id.json"
    _pipeline_base_secure "$dir" dir || return 1
    _pipeline_base_secure "$file" file || return 1
    common="$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd -P)" || return 1
    top="$(_pipeline_base_top "$repo")" || return 1
    jq -e --arg repo "$common" --arg wt "$top" --arg id "$id" '
        .version == 1 and .repo == $repo and .worktree == $wt and .run == $id
        and (.base | type == "string") and (.remote | type == "string") and (.push_url | type == "string")
        and (.nm | type == "string" and (. == "absent" or test("^[0-9]+-[0-9]+$")))' \
        "$file" >/dev/null 2>&1 || return 1
    base="$(jq -r '.base' "$file")"
    [[ "$base" =~ ^[0-9a-f]{40}$ ]] || return 1
    git -C "$repo" cat-file -e "${base}^{commit}" 2>/dev/null || return 1
    jq -r --arg f "$field" '.[$f] // ""' "$file"
}

pipeline_base_get() { _pipeline_base_load "$1" "$2" base; }
pipeline_base_get_field() { _pipeline_base_load "$1" "$2" "$3"; }

pipeline_base_nm_unchanged_now() {
    local now
    [[ -n "${_PB_INIT_DONE:-}" ]] || return 1
    now="$(_pipeline_base_nm_fingerprint "${1:-$_PB_ROOT}")" || return 1
    [[ "$now" == "$_PB_NM" ]]
}

_pipeline_base_expire() {
    local dir
    dir="$(_pipeline_base_dir "$1")" || return 0
    [[ -d "$dir" && ! -L "$dir" ]] || return 0
    find "$dir" -maxdepth 1 \( -name '*.json' -o -name '*.run' \) -type f -mtime +"$_PIPELINE_BASE_TTL_DAYS" \
        -exec rm -f {} + 2>/dev/null || true
}

_pipeline_base_write_record() {
    local repo="$1" dir="$2" id="$3" base="$4" url="$5" nm="$6"
    local top common branch tmp ptr file="$2/$3.json"
    top="$(_pipeline_base_top "$repo")" || { _PB_WHY="the worktree path could not be read"; return 1; }
    common="$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd -P)" || { _PB_WHY="the git directory could not be read"; return 1; }
    branch="$(git -C "$repo" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    tmp="$(mktemp "$dir/.base.XXXXXX")" || { _PB_WHY="the record could not be written"; return 1; }
    if jq -n --arg repo "$common" --arg wt "$top" --arg run "$id" --arg base "$base" --arg url "$url" \
        --arg branch "$branch" --arg nm "$nm" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{version: 1, repo: $repo, worktree: $wt, run: $run, base: $base, remote: $url, push_url: $url, branch: $branch, nm: $nm, created_at: $at}' \
        > "$tmp" && chmod 600 "$tmp" && mv "$tmp" "$file"; then
        ptr="$(_pipeline_base_pointer "$repo")" || { _PB_WHY="the pointer path could not be read"; return 1; }
        tmp="$(mktemp "$dir/.ptr.XXXXXX")" || { _PB_WHY="the pointer could not be written"; return 1; }
        printf '%s\n' "$id" > "$tmp" && mv "$tmp" "$ptr" || { rm -f "$tmp"; _PB_WHY="the pointer could not be written"; return 1; }
        return 0
    fi
    rm -f "$tmp"
    _PB_WHY="the record could not be written"
    return 1
}

pipeline_base_record() {
    local repo="$1" id="$2" dir file url base nm
    _PB_WHY=""
    _PB_TAMPER=""
    _pipeline_base_valid_id "$id" || { _PB_WHY="the run id is not valid"; return 1; }
    dir="$(_pipeline_base_prepare "$repo")" || { _PB_WHY="the record directories are not private directories of this user (a link, another owner, or a mode other than 0700)"; return 1; }
    file="$dir/$id.json"
    [[ ! -e "$file" && ! -L "$file" ]] || { _PB_WHY="a record for this run already exists"; return 1; }
    _pipeline_base_config_clean "$repo" || return 1
    _pipeline_base_origin_url "$repo" "$dir" || return 1
    url="$_PB_URL"
    _pipeline_base_proof "$repo" "$url" || return 1
    base="$_PB_BASE_SHA"
    nm="$(_pipeline_base_nm_fingerprint "$repo")" || { _PB_WHY="node_modules could not be fingerprinted (the walk timed out or the tree is unreadable)"; return 1; }
    _pipeline_base_write_record "$repo" "$dir" "$id" "$base" "$url" "$nm"
}

_pipeline_base_resume_id() {
    local ptr id
    ptr="$(_pipeline_base_pointer "$1")" || return 1
    _pipeline_base_secure "$ptr" file || return 1
    id="$(head -n 1 "$ptr")"
    _pipeline_base_valid_id "$id" || return 1
    printf '%s' "$id"
}

_pipeline_base_adopt() {
    readonly _PB_RUN_ID="$1" _PB_BASE="$2" _PB_PUSH_URL="$3" _PB_NM="$4" _PB_ROOT="$5" _PB_INIT_DONE=1
    export SW_PIPELINE_RUN_ID="$1" SW_PIPELINE_BASE_SHA="$2" SW_PIPELINE_PUSH_URL="$3"
}

_pipeline_base_fail() {
    unset SW_PIPELINE_RUN_ID SW_PIPELINE_BASE_SHA SW_PIPELINE_PUSH_URL
    if declare -F warn >/dev/null 2>&1; then warn "Pipeline base: $1" >&2; else echo "Pipeline base: $1" >&2; fi
}

pipeline_base_init() {
    local root="${PROJECT_ROOT:-.}" id base push nm
    if [[ -n "${_PB_INIT_DONE:-}" ]]; then return 0; fi
    unset SW_PIPELINE_RUN_ID SW_PIPELINE_BASE_SHA SW_PIPELINE_PUSH_URL
    if [[ "${PIPELINE_RESUMING:-false}" == "true" || "${RESUME_FROM_CHECKPOINT:-false}" == "true" ]]; then
        id="$(_pipeline_base_resume_id "$root")" || id=""
        if [[ -n "$id" ]] && base="$(pipeline_base_get "$root" "$id")" \
            && push="$(pipeline_base_get_field "$root" "$id" push_url)" && [[ -n "$push" ]] \
            && nm="$(pipeline_base_get_field "$root" "$id" nm)" && [[ -n "$nm" ]]; then
            _pipeline_base_adopt "$id" "$base" "$push" "$nm" "$root"
            return 0
        fi
        _pipeline_base_fail "no valid base record for this worktree's run: the test stage is blocked. Start the pipeline again from a clean branch at ${BASE_BRANCH:-main}, or restore the run's record."
        return 1
    fi
    _pipeline_base_expire "$root"
    id="run-$(date -u +%Y%m%d%H%M%S)-$$-$RANDOM"
    if pipeline_base_record "$root" "$id" \
        && base="$(pipeline_base_get "$root" "$id")" \
        && push="$(pipeline_base_get_field "$root" "$id" push_url)" \
        && nm="$(pipeline_base_get_field "$root" "$id" nm)"; then
        _pipeline_base_adopt "$id" "$base" "$push" "$nm" "$root"
        return 0
    fi
    if [[ "${_PB_TAMPER:-}" == 1 ]]; then
        _pipeline_base_fail "refusing to start: ${_PB_WHY}. This is evidence that the checkout was altered, so the pipeline does not run."
        return 2
    fi
    _pipeline_base_fail "the start could not be proved: ${_PB_WHY:-unknown reason}. The test stage blocks failing tests only; the pipeline still runs, and passing tests pass."
    return 1
}

pipeline_base_start_or_refuse() {
    local pb_rc=0
    pipeline_base_init || pb_rc=$?
    if [[ "$pb_rc" -eq 2 ]]; then
        error "Pipeline refused to start: evidence of a tampered checkout (see the message above). [pipeline-refused:tampering]"
        if declare -F emit_event >/dev/null 2>&1; then
            emit_event "pipeline.refused" "issue=${ISSUE_NUMBER:-0}" "reason=tampering"
        fi
        return 1
    fi
    return 0
}

pipeline_base_repin() {
    local yes=0 repo="" arg dir pin old="" new logf reply tmp
    for arg in "$@"; do
        case "$arg" in --yes) yes=1 ;; *) repo="$arg" ;; esac
    done
    repo="${repo:-${PROJECT_ROOT:-.}}"
    dir="$(_pipeline_base_prepare "$repo")" || { echo "base-repin: the record directory is not a private directory of this user" >&2; return 1; }
    pin="$dir/origin.url"
    if [[ -n "${SW_TRUSTED_REMOTE_URL:-}" ]]; then new="$SW_TRUSTED_REMOTE_URL"
    else new="$(cd "$repo" && git config --local --get remote.origin.url 2>/dev/null || true)"; fi
    [[ -n "$new" ]] || { echo "base-repin: there is no origin remote to pin" >&2; return 1; }
    if [[ -f "$pin" && ! -L "$pin" ]]; then old="$(head -n 1 "$pin")"; fi
    echo "Pinned origin URL: ${old:-(none)}"
    echo "New origin URL:    $new"
    if [[ "$old" == "$new" ]]; then echo "Already pinned to this URL; nothing to change."; return 0; fi
    if [[ "$yes" -ne 1 ]]; then
        { : < /dev/tty; } 2>/dev/null || { echo "base-repin: confirming needs a terminal; pass --yes to confirm non-interactively" >&2; return 1; }
        printf 'Repin the base record of %s to the new URL? Type yes to confirm: ' "$repo" > /dev/tty
        read -r reply < /dev/tty || reply=""
        [[ "$reply" == "yes" ]] || { echo "base-repin: not confirmed; nothing changed" >&2; return 1; }
    fi
    tmp="$(mktemp "$dir/.origin.XXXXXX")" || { echo "base-repin: could not write the pin" >&2; return 1; }
    if printf '%s\n' "$new" > "$tmp" && mv "$tmp" "$pin"; then :; else rm -f "$tmp"; echo "base-repin: could not write the pin" >&2; return 1; fi
    logf="$dir/repin.log"
    ( umask 077; printf '%s user=%s old=%s new=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" "${old:-none}" "$new" >> "$logf" )
    chmod 600 "$logf" 2>/dev/null || true
    echo "Repinned. The change is in $logf."
}

pipeline_base_release() {
    local root="${1:-${PROJECT_ROOT:-.}}" ptr id dir
    dir="$(_pipeline_base_dir "$root" 2>/dev/null)" || dir=""
    ptr="$(_pipeline_base_pointer "$root" 2>/dev/null)" || ptr=""
    if [[ -n "$ptr" && -f "$ptr" && ! -L "$ptr" ]]; then
        id="$(head -n 1 "$ptr" 2>/dev/null || true)"
        if [[ -n "$dir" ]] && _pipeline_base_valid_id "$id" && [[ ! -L "$dir/$id.json" ]]; then rm -f "$dir/$id.json"; fi
        rm -f "$ptr"
    fi
    if [[ -n "$dir" && -n "${_PB_RUN_ID:-}" && -f "$dir/$_PB_RUN_ID.json" && ! -L "$dir/$_PB_RUN_ID.json" ]]; then
        rm -f "$dir/$_PB_RUN_ID.json"
    fi
    unset SW_PIPELINE_RUN_ID SW_PIPELINE_BASE_SHA SW_PIPELINE_PUSH_URL
    return 0
}
