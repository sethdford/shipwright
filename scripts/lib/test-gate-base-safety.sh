#!/usr/bin/env bash
# test-gate-base-safety.sh — worktree integrity, node_modules farm, script checksums, and owner-death guard
# for lib/test-gate-baseline.sh (#8671). Sourced by test-gate-baseline.sh. Bash 3.2 compatible.

[[ -n "${_SW_TEST_GATE_BASE_SAFETY_LOADED:-}" ]] && return 0
_SW_TEST_GATE_BASE_SAFETY_LOADED=1

# Kept in memory at load time so base runs never source an agent-writable copy of test-gate-env.sh.
_TG_ENV_BODY="$(cat "$_TG_LIB_DIR/test-gate-env.sh" 2>/dev/null || true)"
_TG_OUT=""
_TG_GUARD=""
_TG_SCRIPT_SUMS=""
_TG_NM_EXPECT=""
_TG_IGNORED1=""

# _tg_guard_start <root> <wt> <tmp> <out> — removes the base worktree if the owner dies during setup.
_tg_guard_start() {
    local root="$1" wt="$2" tmp="$3" out="$4" owner="$$"
    set -m
    (
        trap '' HUP PIPE
        trap - INT TERM EXIT
        while kill -0 "$owner" 2>/dev/null; do sleep 1; done
        git -C "$root" worktree remove --force "$wt" >/dev/null 2>&1 || true
        git -C "$root" worktree prune >/dev/null 2>&1 || true
        rm -f "$out"/* 2>/dev/null || true
        rmdir "$out" 2>/dev/null || true
        rmdir "$tmp"/wt.* "$tmp"/nm.* 2>/dev/null || true
        rmdir "$tmp" 2>/dev/null || true
    ) </dev/null >/dev/null 2>&1 &
    _TG_GUARD="$!"
    set +m
}

_tg_guard_stop() {
    if [[ -n "$_TG_GUARD" ]]; then
        kill -KILL "$_TG_GUARD" 2>/dev/null || true
        { wait "$_TG_GUARD"; } 2>/dev/null || true
        _TG_GUARD=""
    fi
}

_tg_cleanup_out() {
    if [[ -n "$_TG_OUT" ]]; then
        rm -f "$_TG_OUT"/* 2>/dev/null || true
        rmdir "$_TG_OUT" 2>/dev/null || true
        _TG_OUT=""
    fi
}

_tg_prepare_base_scripts() {
    local wt="$1" cmd="$2"
    printf '%s\n' "$cmd" > "$_TG_OUT/cmd.sh"
    {
        printf 'cd "%s" || exit 1\n' "$wt"
        printf 'unset SW_TEST_JAIL\n'
        printf 'export PROJECT_ROOT="%s" FAIL_LOG_LINES=100000\n' "$wt"
        printf 'source "%s/test-gate-env.sh"\n' "$_TG_OUT"
        printf 'sw_test_gate_env bash "%s/cmd.sh"\n' "$_TG_OUT"
    } > "$_TG_OUT/run.sh"
    printf '%s\n' "$_TG_ENV_BODY" > "$_TG_OUT/test-gate-env.sh"
    _TG_SCRIPT_SUMS="$(cksum "$_TG_OUT/run.sh" "$_TG_OUT/cmd.sh" "$_TG_OUT/test-gate-env.sh")"
}

_tg_resolve() {
    local p="$1" depth="${2:-0}" d b t
    [[ "$depth" -lt 20 ]] || return 1
    d="$(cd -P "$(dirname "$p")" 2>/dev/null && pwd -P)" || return 1
    b="$(basename "$p")"
    if [[ -L "$d/$b" ]]; then
        t="$(readlink "$d/$b")" || return 1
        case "$t" in
            /*) _tg_resolve "$t" $((depth + 1)) ;;
            *) _tg_resolve "$d/$t" $((depth + 1)) ;;
        esac
        return
    fi
    printf '%s/%s' "$d" "$b"
}

_tg_link_entry() {
    local entry="$1" dest="$2" rootreal="$3" wt="$4" real rel
    real="$(_tg_resolve "$entry")" || return 0
    case "$real" in
        "$rootreal"/node_modules|"$rootreal"/node_modules/*) ln -s "$real" "$dest" 2>/dev/null || true ;;
        "$rootreal"/*)
            rel="${real#"$rootreal"/}"
            ln -s "$wt/$rel" "$dest" 2>/dev/null || true ;;
        *) ln -s "$real" "$dest" 2>/dev/null || true ;;
    esac
}

_tg_build_base_nm() {
    local root="$1" wt="$2" dest="${3:-$2/node_modules}" nm rootreal entry name sub
    [[ -e "$root/node_modules" ]] || return 0
    nm="$(cd "$root/node_modules" 2>/dev/null && pwd -P)" || return 0
    rootreal="$(cd "$root" && pwd -P)" || return 0
    mkdir -p "$dest" || return 0
    for entry in "$nm"/* "$nm"/.[!.]*; do
        [[ -e "$entry" || -L "$entry" ]] || continue
        name="${entry##*/}"
        if [[ -d "$entry" && ! -L "$entry" && "$name" == @* ]]; then
            mkdir -p "$dest/$name"
            for sub in "$entry"/* "$entry"/.[!.]*; do
                [[ -e "$sub" || -L "$sub" ]] || continue
                _tg_link_entry "$sub" "$dest/$name/${sub##*/}" "$rootreal" "$wt"
            done
        else
            _tg_link_entry "$entry" "$dest/$name" "$rootreal" "$wt"
        fi
    done
}

_tg_worktree_status() {
    git -C "$1" status --porcelain --ignored -- . ':!node_modules' 2>/dev/null || true
}

_tg_ignored_fingerprint() {
    local wt="$1" f
    git -C "$wt" ls-files -o -i --exclude-standard -z -- . ':!node_modules' 2>/dev/null |
        while IFS= read -r -d '' f; do
            [[ -f "$wt/$f" ]] && printf '%s %s\n' "$(cksum < "$wt/$f" 2>/dev/null)" "$f"
        done
}

_tg_base_state() {
    printf '%s\n' "$(_tg_worktree_status "$1")"
    _tg_ignored_fingerprint "$1"
}

_tg_nm_listing() {
    local dir="$1"
    if [[ ! -e "$dir/node_modules" && ! -L "$dir/node_modules" ]]; then
        printf 'absent\n'
        return 0
    fi
    ( cd "$dir" && find -P node_modules 2>/dev/null | LC_ALL=C sort | while IFS= read -r p; do
        if [ -L "$p" ]; then printf 'L %s -> %s\n' "$p" "$(readlink "$p")"
        elif [ -d "$p" ]; then printf 'D %s\n' "$p"
        else printf 'F %s\n' "$p"
        fi
      done )
}

# _tg_setup_base_farm <root> <wt> <base> — validates clean worktree and places node_modules farm.
_tg_setup_base_farm() {
    local root="$1" wt="$2" base="$3" stage
    if [[ -n "$(_tg_worktree_status "$wt")" ]]; then
        TG_BASE_REASON="the base worktree changed while it was created (a process outside the test group wrote into it)"
        return 1
    fi
    if declare -F sw_env_hydrate >/dev/null; then
        sw_env_hydrate "$root" "$wt" --ref "$base" --restore-only --quiet >/dev/null 2>&1 || true
    fi
    if [[ ! -e "$wt/node_modules" && ! -L "$wt/node_modules" ]]; then
        stage="$(mktemp -d "$_TG_TMP/nm.XXXXXX")" || { TG_BASE_REASON="could not create the staging dir"; return 1; }
        _tg_build_base_nm "$root" "$wt" "$stage/node_modules"
        _TG_NM_EXPECT="$(_tg_nm_listing "$stage")"
        if [[ -e "$stage/node_modules" ]]; then
            if [[ -e "$wt/node_modules" || -L "$wt/node_modules" ]] || ! mv "$stage/node_modules" "$wt/node_modules"; then
                rm -rf "$stage"
                TG_BASE_REASON="the base worktree changed before its farm could be placed (node_modules appeared in it; a process outside the test group wrote into it)"
                return 1
            fi
        fi
        rm -rf "$stage"
    else
        _TG_NM_EXPECT="$(_tg_nm_listing "$wt")"
    fi
    if [[ "$(_tg_nm_listing "$wt")" != "$_TG_NM_EXPECT" ]]; then
        TG_BASE_REASON="the base worktree changed before the base ran (its node_modules differs from the farm that was built; a process outside the test group wrote into it)"
        return 1
    fi
    return 0
}

_tg_check_base_after_run1() {
    local wt="$1"
    if [[ -n "$(git -C "$wt" status --porcelain -- . ':!node_modules' 2>/dev/null)" ]]; then
        TG_BASE_REASON="the base worktree changed while the base ran (a tracked or untracked file was written)"
        return 1
    fi
    _TG_IGNORED1="$(_tg_base_state "$wt")"
    return 0
}
