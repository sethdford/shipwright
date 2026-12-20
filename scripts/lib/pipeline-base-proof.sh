#!/usr/bin/env bash
# pipeline-base-proof.sh — remote proof, isolated git, and node_modules fingerprinting for pipeline-base.sh (#8671).
# Sourced by scripts/lib/pipeline-base.sh. Bash 3.2 compatible.

[[ -n "${_PIPELINE_BASE_PROOF_LOADED:-}" ]] && return 0
_PIPELINE_BASE_PROOF_LOADED=1

_PIPELINE_BASE_TAMPER_CFG='^url\..*\.insteadof$'
_PIPELINE_BASE_NOTE_CFG='^(remote\..*\.pushurl|url\..*\.pushinsteadof)$'

# _pipeline_base_nm_fingerprint <repo> — checksum of node_modules, or "absent". Follows symlinks (find -L)
# and includes each link's target. Non-zero on timeout or unreadable tree (fail closed).
_pipeline_base_nm_fingerprint() {
    local nm out
    if [[ ! -e "$1/node_modules" && ! -L "$1/node_modules" ]]; then printf 'absent'; return 0; fi
    nm="$(cd "$1/node_modules" 2>/dev/null && pwd -P)" || return 1
    out="$(perl -e 'alarm shift; exec @ARGV' "${SW_PIPELINE_NM_TIMEOUT:-120}" bash -c '
        cd "$1" || exit 1
        {
            find -L . -type f -print0 2>/dev/null | LC_ALL=C sort -z | xargs -0 cksum 2>/dev/null
            find . -type l -print 2>/dev/null | LC_ALL=C sort | while IFS= read -r l; do
                printf "link %s -> %s\n" "$l" "$(readlink "$l")"
            done
        } | cksum
    ' _ "$nm")" || return 1
    printf '%s' "$out" | awk '{ print $1 "-" $2 }'
}

# _pipeline_base_config_clean <repo> — fails early when the checkout's config rewrites the origin URL.
_pipeline_base_config_clean() {
    local bad note
    bad="$(GIT_NO_REPLACE_OBJECTS=1 git -C "$1" config --local --includes --get-regexp "$_PIPELINE_BASE_TAMPER_CFG" 2>/dev/null || true)"
    bad="$bad$(GIT_NO_REPLACE_OBJECTS=1 git -C "$1" config --worktree --includes --get-regexp "$_PIPELINE_BASE_TAMPER_CFG" 2>/dev/null || true)"
    if [[ -n "$bad" ]]; then
        _PB_WHY="the checkout's config rewrites the origin URL (url.*.insteadOf), so the URL it names is not the one git would use. Remove that entry from the checkout's config, then start again"
        _PB_TAMPER=1
        return 1
    fi
    note="$(GIT_NO_REPLACE_OBJECTS=1 git -C "$1" config --local --includes --get-regexp "$_PIPELINE_BASE_NOTE_CFG" 2>/dev/null || true)"
    if [[ -n "$note" ]]; then
        echo "Pipeline base: note: the checkout sets a push-only URL (pushurl or pushInsteadOf). It does not affect the base proof." >&2
    fi
    return 0
}

# _pipeline_base_origin_url <repo> <dir> — resolves and pins the origin fetch URL in _PB_URL.
_pipeline_base_origin_url() {
    local repo="$1" dir="$2" url="" pin="$2/origin.url" tmp
    if [[ -n "${SW_TRUSTED_REMOTE_URL:-}" ]]; then
        url="$SW_TRUSTED_REMOTE_URL"
        tmp="$(mktemp "$dir/.origin.XXXXXX")" || { _PB_WHY="the origin URL pin could not be written"; return 1; }
        if printf '%s\n' "$url" > "$tmp" && mv "$tmp" "$pin"; then _PB_URL="$url"; return 0; fi
        rm -f "$tmp"; _PB_WHY="the origin URL pin could not be written"; return 1
    fi
    url="$(cd "$repo" && GIT_NO_REPLACE_OBJECTS=1 git config --local --get remote.origin.url 2>/dev/null || true)"
    if [[ -z "$url" ]]; then
        _PB_WHY="there is no origin remote, so the base cannot be proved against the remote"
        return 1
    fi
    if [[ -e "$pin" || -L "$pin" ]]; then
        _pipeline_base_secure "$pin" file || { _PB_WHY="the origin URL pin is not a private file"; return 1; }
        if [[ "$(head -n 1 "$pin")" != "$url" ]]; then
            _PB_WHY="the origin URL differs from the one pinned at the first start. If the change is deliberate (a rename, or https to ssh), a person runs: shipwright pipeline base-repin"
            _PB_TAMPER=1
            return 1
        fi
    else
        tmp="$(mktemp "$dir/.origin.XXXXXX")" || { _PB_WHY="the origin URL pin could not be written"; return 1; }
        if printf '%s\n' "$url" > "$tmp" && mv "$tmp" "$pin"; then :; else rm -f "$tmp"; _PB_WHY="the origin URL pin could not be written"; return 1; fi
    fi
    _PB_URL="$url"
}

# _pipeline_base_git_raw <scratch> <git args...> — runs git in an isolated scratch dir with no checkout or global config.
_pipeline_base_git_raw() {
    local scratch="$1"; shift
    local -a cfg envs=()
    local n=0 pair
    cfg=(credential.helper= core.askPass= http.extraheader= http.proxy= https.proxy= core.gitProxy=
         protocol.file.allow=user core.hooksPath=/dev/null core.fsmonitor=false core.commitGraph=false
         http.lowSpeedLimit=1000 http.lowSpeedTime=30)
    if [[ -n "$_PB_SSH_CMD" ]]; then
        cfg=("${cfg[@]}" "core.sshCommand=$_PB_SSH_CMD")
    fi
    for pair in "${cfg[@]}"; do
        envs=(${envs[@]+"${envs[@]}"} "GIT_CONFIG_KEY_$n=${pair%%=*}" "GIT_CONFIG_VALUE_$n=${pair#*=}")
        n=$((n + 1))
    done
    (
        cd "$scratch" || exit 1
        env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY \
            -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_CONFIG -u GIT_CONFIG_PARAMETERS \
            -u GIT_EXEC_PATH -u GIT_TEMPLATE_DIR -u GIT_NAMESPACE \
            GIT_CEILING_DIRECTORIES="$scratch" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
            GIT_CONFIG_COUNT="$n" ${envs[@]+"${envs[@]}"} \
            GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 SSH_AUTH_SOCK="${_PB_SSH_AUTH_SOCK:-}" \
            git "$@"
    )
}

# _pipeline_base_user_ssh — ssh command from pipeline env; defaults to BatchMode ssh when unset.
_pipeline_base_user_ssh() {
    if [[ -n "${GIT_SSH_COMMAND:-}" || -n "${GIT_SSH:-}" ]]; then
        return 0
    fi
    printf '%s' 'ssh -o BatchMode=yes -o ConnectTimeout=20'
}

# _pipeline_base_git <scratch> <git args...> — isolated git inside the gate's credential scrub when loaded.
_pipeline_base_git() {
    local ssh_cmd
    ssh_cmd="$(_pipeline_base_user_ssh)"
    if declare -F sw_test_gate_env >/dev/null 2>&1; then
        # The gate blanks SSH_AUTH_SOCK for test code (#9072); this trusted fetch still needs the user's agent.
        _PB_SSH_CMD="$ssh_cmd" _PB_SSH_AUTH_SOCK="${SSH_AUTH_SOCK:-}" SW_TEST_JAIL="" sw_test_gate_env _pipeline_base_git_raw "$@"
    else
        _PB_SSH_CMD="$ssh_cmd" _PB_SSH_AUTH_SOCK="${SSH_AUTH_SOCK:-}" _pipeline_base_git_raw "$@"
    fi
}

_pipeline_base_scrub() {
    case "$1" in
        "${TMPDIR:-/tmp}"/sw-base-proof.*) [[ -d "$1" && ! -L "$1" ]] && rm -rf "$1" ;;
    esac
    return 0
}

_pipeline_base_remote_sha() {
    local url="$1" branch="$2" scratch="$3" sha
    sha="$(_pipeline_base_git "$scratch" ls-remote --heads "$url" "refs/heads/$branch" 2>/dev/null |
        BR="$branch" awk 'BEGIN { want = "refs/heads/" ENVIRON["BR"] } $2 == want { print $1; exit }')" || return 1
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && printf '%s' "$sha"
}

# _pipeline_base_proof <repo> <url> — proves HEAD is the fork point of origin/<base-branch> into _PB_BASE_SHA.
_pipeline_base_proof() {
    local repo="$1" url="$2" branch sha head fork scratch proof objdir
    branch="${BASE_BRANCH:-main}"
    scratch="$(mktemp -d "${TMPDIR:-/tmp}/sw-base-proof.XXXXXX")" || { _PB_WHY="no temporary directory for the proof"; return 1; }
    proof="$scratch/proof.git"
    _PB_WHY="the branch is not at the fork point of origin/$branch as the remote reports it, or the remote could not be read"
    sha="$(_pipeline_base_remote_sha "$url" "$branch" "$scratch")" || sha=""
    [[ -n "$sha" ]] || { _pipeline_base_scrub "$scratch"; return 1; }
    head="$(cd "$repo" && GIT_NO_REPLACE_OBJECTS=1 git rev-parse --verify -q HEAD 2>/dev/null)" || head=""
    [[ "$head" =~ ^[0-9a-f]{40}$ ]] || { _pipeline_base_scrub "$scratch"; return 1; }
    objdir="$(cd "$repo" && cd "$(git rev-parse --git-common-dir 2>/dev/null)/objects" 2>/dev/null && pwd -P)" || objdir=""
    [[ -n "$objdir" ]] || { _pipeline_base_scrub "$scratch"; return 1; }
    fork=""
    if _pipeline_base_git "$scratch" init -q --bare "$proof" \
        && printf '%s\n' "$objdir" > "$proof/objects/info/alternates" \
        && _pipeline_base_git "$scratch" --git-dir="$proof" fetch -q --no-tags --no-write-fetch-head "$url" "$sha" >/dev/null 2>&1; then
        fork="$(_pipeline_base_git "$scratch" --git-dir="$proof" merge-base "$head" "$sha" 2>/dev/null)" || fork=""
    fi
    _pipeline_base_scrub "$scratch"
    [[ -n "$fork" && "$fork" == "$head" ]] || return 1
    _PB_BASE_SHA="$head"
}
