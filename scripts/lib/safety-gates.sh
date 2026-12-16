# shellcheck shell=bash
# safety-gates.sh — bash callers of the Wave 1a safety gates (ADR-0007).
# The decisions live in TypeScript (`shipwright gates`, `shipwright intake`); this file only
# calls them. Everything fails closed: exit 0 from the CLI is the only "yes"; any other status,
# a signal, or a missing Bun means nothing is dispatched or filed.
[[ -n "${_SAFETY_GATES_LOADED:-}" ]] && return 0
_SAFETY_GATES_LOADED=1

_SAFETY_GATES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "${_SAFETY_GATES_DIR}/gh-write.sh" ]]; then source "${_SAFETY_GATES_DIR}/gh-write.sh"; elif [[ -n "${SW_F10_GH_WRITE_LIB:-}" && -f "$SW_F10_GH_WRITE_LIB" ]]; then source "$SW_F10_GH_WRITE_LIB"; fi
SW_TS_CLI="${SW_TS_CLI:-$(cd "${_SAFETY_GATES_DIR}/../.." && pwd)/src/cli.ts}"

# _sw_ts <args...> — runs the TypeScript CLI; 127 when Bun is missing.
_sw_ts() {
    local bun_bin="${SW_BUN:-bun}"
    if ! command -v "$bun_bin" >/dev/null 2>&1; then
        echo "safety gates: ${bun_bin} not found — failing closed" >&2
        return 127
    fi
    "$bun_bin" "$SW_TS_CLI" "$@"
}

# _safety_gates_log <level> <message> — the daemon log when loaded, else stderr.
_safety_gates_log() {
    if [[ "$(type -t daemon_log 2>/dev/null)" == "function" ]]; then
        daemon_log "$1" "$2"
    else
        echo "safety gates: $2" >&2
    fi
}

# _sw_lower <text> — lowercase (bash 3.2 has no ${var,,}).
_sw_lower() {
    printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# safety_gates_ok <retry> — 0 only when dispatch is allowed; otherwise the CLI's exit code
# (1 blocked or unverifiable, 2 usage, 127 no Bun, anything else). The report goes to stderr.
# retry: the retry number about to be dispatched (0 = first dispatch, N = Nth retry). Required:
# a missing or non-numeric count returns 2, because an unknown count must not read as "first".
# --no-github is passed only when the daemon itself runs with NO_GITHUB=true.
safety_gates_ok() {
    local retry="${1:-}"
    if [[ ! "$retry" =~ ^(0|[1-9][0-9]{0,8})$ ]]; then
        echo "safety gates: invalid retry count — failing closed" >&2
        return 2
    fi
    local args=(gates check --retry "$retry")
    if [[ "${NO_GITHUB:-false}" == "true" ]]; then
        args+=(--no-github)
    fi
    local rc=0
    _sw_ts "${args[@]}" >&2 || rc=$?
    return "$rc"
}

# patrol_issue_create [--intake-label LABEL] <gh issue create args...> — files the issue only
# when the intake gate allows it (open issues with LABEL under the cap, no open issue with the
# same title fingerprint). LABEL defaults to $PATROL_LABEL (auto-patrol); pass the label the
# site actually applies when it differs. The title must be given as `--title VALUE`; the
# `--title=VALUE` and `-t` forms are refused (2) because the gate would not see the title.
# `--repo R` / `-R R` scopes the gate to that repo (GH_REPO). Newlines in the title become
# spaces. The title goes to the gate as one argv element, never through a shell string.
# A refusal is logged with the gate's exit code and returns 1.
patrol_issue_create() {
    local intake_label="${PATROL_LABEL:-auto-patrol}"
    if [[ "${1:-}" == "--intake-label" ]]; then
        if [[ $# -lt 2 ]]; then
            _safety_gates_log ERROR "patrol_issue_create: --intake-label needs a value"
            return 2
        fi
        intake_label="$2"
        shift 2
    fi
    local args=() title="" repo="" prev="" arg
    for arg in "$@"; do
        case "$prev" in
            --title)
                arg="$(printf '%s' "$arg" | tr -s '\r\n' '  ' | sed 's/[[:space:]]*$//')"
                title="$arg"
                ;;
            --repo | -R)
                repo="$arg"
                ;;
            --body | --label | -b | -l | --assignee | -a | --milestone | -m | --project | -p) ;;
            *)
                case "$arg" in
                    --title=* | -t | -t?*)
                        _safety_gates_log ERROR "patrol_issue_create: use --title VALUE (got ${arg%%=*})"
                        return 2
                        ;;
                    --repo=*) repo="${arg#--repo=}" ;;
                esac
                ;;
        esac
        args+=("$arg")
        # An option's value is never itself treated as an option
        if [[ "$prev" =~ ^(--title|--repo|-R|--body|--label|-b|-l|--assignee|-a|--milestone|-m|--project|-p)$ ]]; then
            prev=""
        else
            prev="$arg"
        fi
    done
    local out="" rc=0
    if [[ -n "$repo" ]]; then
        out="$(GH_REPO="$repo" _sw_ts intake check --title "$title" --label "$intake_label" 2>&1)" || rc=$?
    else
        out="$(_sw_ts intake check --title "$title" --label "$intake_label" 2>&1)" || rc=$?
    fi
    if [[ "$rc" -ne 0 ]]; then
        local reason
        reason="$(printf '%s\n' "$out" | grep -m1 '✗' || printf '%s\n' "$out" | head -1)"
        _safety_gates_log WARN "Patrol issue not filed: intake gate refused (rc=${rc}): ${reason}"
        return 1
    fi
    sw_gh_write issue create ${args[@]+"${args[@]}"}
}

# Shared hold-label list for both daemon polling and CI dispatch (ADR-0007, #8802).
# Auto-filed issues (label $PATROL_LABEL, default auto-patrol), stuck/failed/infra issues, and
# claimed:* issues are held until a human clears them. Labels match ignoring case.
DISPATCH_HOLD_LABELS=("shipwright-stuck" "shipwright-failed" "shipwright-infra-issue")

# dispatch_hold_labels — prints every exact hold label (lowercased), one per line.
dispatch_hold_labels() {
    printf '%s\n' "$(_sw_lower "${PATROL_LABEL:-auto-patrol}")"
    local lbl
    for lbl in "${DISPATCH_HOLD_LABELS[@]}"; do
        printf '%s\n' "$(_sw_lower "$lbl")"
    done
}

# dispatch_eligible <labels-csv> [own-claim-machine] — 0 when an issue with these labels may be
# dispatched. Reads the same hold-label list as dispatchable_issue_numbers. When own-claim-machine
# is supplied, `claimed:<own-claim-machine>` is allowed so a daemon can drain its own queued claims
# while still skipping issues claimed by other machines.
dispatch_eligible() {
    local labels own_claim hold lbl
    labels="$(_sw_lower "${1:-}")"
    own_claim="$(_sw_lower "${2:-}")"
    while IFS= read -r hold; do
        [[ -z "$hold" ]] && continue
        case ",${labels}," in
            *",${hold},"*) return 1 ;;
        esac
    done < <(dispatch_hold_labels)
    local old_ifs="$IFS"
    IFS=','
    for lbl in $labels; do
        case "$lbl" in
            claimed:*)
                if [[ -z "$own_claim" || "$lbl" != "claimed:${own_claim}" ]]; then
                    IFS="$old_ifs"
                    return 1
                fi
                ;;
        esac
    done
    IFS="$old_ifs"
    return 0
}

# dispatchable_issue_numbers — reads `gh issue list --json number,labels` on stdin and prints the
# numbers of the issues the CI workflows may dispatch, one per line: not carrying any label in
# dispatch_hold_labels, and not claimed by a daemon (a claimed:<machine> label).
# Anything but an array of issues exits non-zero.
dispatchable_issue_numbers() {
    local held_json
    held_json=$(dispatch_hold_labels | jq -R . | jq -s .) || return 1
    jq -r --argjson held "$held_json" '
        if type == "array" then .[] else error("issue list is not an array") end
        | select(any(.labels[].name | ascii_downcase; IN($held[]) or startswith("claimed:")) | not)
        | .number'
}


# _fleet_token — prints the dashboard fleet token, read as the dashboard reads it: the trimmed
# $SHIPWRIGHT_FLEET_TOKEN, or when that is unset or blank the trimmed contents of
# $SHIPWRIGHT_FLEET_TOKEN_FILE (the recommended form; warns unless the file is mode 600).
# Prints nothing when neither is set. Returns 1 when the file is unreadable or empty, or the token
# is not printable ASCII without spaces (`^[!-~]+$`; anything else could inject a header).
# Messages never include the token.
_fleet_token() {
    local token="${SHIPWRIGHT_FLEET_TOKEN:-}" file="${SHIPWRIGHT_FLEET_TOKEN_FILE:-}"
    [[ -z "${token//[[:space:]]/}" ]] && token=""
    if [[ -z "$token" && -n "$file" ]]; then
        if [[ ! -f "$file" || ! -r "$file" ]]; then
            echo "fleet token: cannot read SHIPWRIGHT_FLEET_TOKEN_FILE (${file})" >&2
            return 1
        fi
        local mode
        mode="$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file" 2>/dev/null || true)"
        if [[ ! "$mode" =~ ^[0-7]+$ ]] || (( 8#$mode & 8#077 )); then
            echo "fleet token: warning: SHIPWRIGHT_FLEET_TOKEN_FILE (${file}) should be mode 600 (is ${mode:-unknown})" >&2
        fi
        token="$(cat "$file")"
        if [[ -z "${token//[[:space:]]/}" ]]; then
            echo "fleet token: SHIPWRIGHT_FLEET_TOKEN_FILE (${file}) is empty" >&2
            return 1
        fi
    fi
    token="${token#"${token%%[![:space:]]*}"}"
    token="${token%"${token##*[![:space:]]}"}"
    [[ -z "$token" ]] && return 0
    if [[ -n "$(printf '%s' "$token" | LC_ALL=C tr -d '!-~')" ]]; then
        echo "fleet token: the token must be printable ASCII without spaces — refusing to send it" >&2
        return 1
    fi
    printf '%s' "$token"
}

# fleet_curl <curl args...> — curl to a dashboard fleet route (/api/claim*, /api/connect/*) with
# the `X-Shipwright-Token` header (_fleet_token). The header goes to curl on stdin (`-H @-`, which
# needs curl >= 7.55), so the token never appears in argv, `ps` or logs, and xtrace (`set -x`) is
# suspended for the call. stdin belongs to the header: caller args `@-`, `-K`/`--config` are
# refused (2). Send a secret body with `--data-binary @<(printf '%s' "$body")`, not `-d`.
# No token configured: plain curl, no header (a loopback dashboard without a token).
# Returns curl's exit status, 2 for a refused arg, or 125 (curl not run) when a configured token
# cannot be used. curl exits 0 on HTTP errors unless --fail is given: callers that gate on the
# call must check the HTTP status (-w '%{http_code}').
fleet_curl() {
    local _fleet_xtrace=0 _fleet_rc=0
    case "$-" in *x*) _fleet_xtrace=1; set +x ;; esac
    _fleet_curl "$@" || _fleet_rc=$?
    [[ "$_fleet_xtrace" -eq 1 ]] && set -x
    return "$_fleet_rc"
}

_fleet_curl() {
    local arg
    for arg in "$@"; do
        case "$arg" in
            @- | -K | -K?* | --config | --config=*)
                echo "fleet_curl: refusing caller arg ${arg%%=*} (stdin and config carry the token header)" >&2
                return 2
                ;;
        esac
    done
    local token
    token="$(_fleet_token)" || return 125
    if [[ -z "$token" ]]; then
        curl "$@"
        return
    fi
    # A redirect, not a pipe: bash 3.2 does not pass a caller's <(...) fd (e.g. a body) into a
    # pipeline subshell inside a function.
    curl -H @- "$@" < <(printf 'X-Shipwright-Token: %s\n' "$token")
}
