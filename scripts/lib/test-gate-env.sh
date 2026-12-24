#!/usr/bin/env bash
# lib/test-gate-env.sh — run a test command without credentials (#8608, #8616, #8617).
#
# The build loop's test gate runs the project's whole test suite. Inside a pipeline the
# environment holds the GitHub token and the Claude token, so any suite that talks to real
# services (sw-e2e-integration-test.sh did) would file real issues, start nested pipelines in
# the agent's working tree and spend money. Tests get no credentials: GitHub and Claude
# tokens are removed, gh is pointed at an empty config dir (so a keyring login on a dev
# machine is not used either), git's saved credentials are reset, and
# SHIPWRIGHT_IN_TEST_GATE=1 lets real-service suites refuse.
#
# Git's saved credentials are reset globally (http.extraheader, credential.helper), for every remote
# URL the repo configures (http.<url>.extraheader, credential.<url>.helper, #8617), and for every
# http.*.extraheader and credential.*.helper key the config holds, whatever its host or path scope
# (GHES, path-scoped headers): the token actions/checkout saves can be scoped to any URL. Not covered:
# submodule URLs and URLs that url.<base>.insteadOf rewrites, which are not read as remotes. The Claude CLI gets an empty config dir
# (CLAUDE_CONFIG_DIR): the login is not found from an empty dir (`claude auth status` reports
# loggedIn false for an empty dir; no model call is made, #8616). On macOS the login may live in the keychain;
# with the empty dir the CLI reports no login. The agent env (agent-exec.sh) keeps the Claude login and
# does not do this.
#
# Not covered: credentials a tool reads from the OS keychain other than claude's own login (gh
# uses none when its config dir is empty), and ~/.netrc, which curl reads from $HOME with no
# environment variable to redirect it (#8616). Real-service suites must also check
# SHIPWRIGHT_IN_TEST_GATE themselves.
#
#   sw_test_gate_env bash -c "$test_cmd"          # a command
#   ( sw_test_gate_scrub && eval "$TEST_CMD" )      # an eval'd command string, in a subshell
#
# Always `&&` after the scrub: if it fails, the command must not run (fail closed).

[[ -n "${_SW_TEST_GATE_ENV_LOADED:-}" ]] && return 0
_SW_TEST_GATE_ENV_LOADED=1

# _sw_scrub_github_creds — drop GitHub, fleet and git credentials from the current shell. Shared
# with agent-exec.sh. It does not check for a subshell: each caller must (see sw_test_gate_scrub).
# Returns 1 if the remote list cannot be read, so the caller can refuse to run.
# _sw_pct_decode TEXT — TEXT with every %XX escape decoded, repeated until stable (bounded). printf %b is
# not used: a \c in the input would truncate the output and hide a character.
_sw_pct_decode() {
    local cur="$1" prev out hex i
    for ((i = 0; i < 4; i++)); do
        prev="$cur"
        out=""
        while [[ "$cur" == *%* ]]; do
            out+="${cur%%%*}"
            cur="${cur#*%}"
            hex="${cur:0:2}"
            cur="${cur:2}"
            if [[ "$hex" =~ ^[0-9A-Fa-f]{2}$ ]]; then
                out+="$(printf "\\x$hex")"
            else
                out+="%$hex"
            fi
        done
        cur="$out$cur"
        [[ "$cur" == "$prev" ]] && break
    done
    printf '%s' "$cur"
}

# _sw_has_userinfo TEXT — true when TEXT holds an http or https URL (scheme in any case) whose authority
# carries any userinfo: a username with or without a password. Default-deny: a username alone can be a
# token, and no token shape is trusted. The authority is what precedes the first / ? or # after the scheme,
# percent-decoded first, so %40 cannot hide the @; the userinfo is everything before the last @ in it.
# ssh://, git:// and scp-style user@host:path are not URLs of this kind and are never refused.
_sw_has_userinfo() {
    local text="$1" lower rest auth decoded
    lower="$(printf '%s' "$text" | tr 'A-Z' 'a-z')"
    [[ "$lower" =~ (^|[^a-z0-9+-])https?:// ]] || return 1
    # Index just after the first matched scheme in the lowercased copy (tr keeps the length), then the
    # rest of the original text from there, with its case.
    local m="${BASH_REMATCH[0]}" pre start
    pre="${lower%%"$m"*}"
    start=$(( ${#pre} + ${#m} ))
    rest="${text:$start}"
    auth="${rest%%[/?#]*}"
    decoded="$(_sw_pct_decode "$auth")"
    [[ "$decoded" == *@* ]]
}

# _sw_redact_key KEY — KEY with the URL inside it replaced, so a log never shows a credential.
_sw_redact_key() {
    case "$1" in
        *://*) printf '%s://<redacted>.%s' "${1%%://*}" "${1##*.}" ;;
        *) printf '%s' "$1" ;;
    esac
}

# _sw_refuse_creds_in_config — return 1 (refuse) when the effective git config carries credentials: in a
# remote URL or pushurl, in a url.<base>.insteadOf / pushInsteadOf (its key or its value), or in an
# http.<url>.extraheader or credential.<url>.helper key. The message names the config scope and a
# redacted key. It never prints a key's URL or any value: those are the credentials.
_sw_refuse_creds_in_config() {
    local rc=0 out line scope rest key value bad=0
    out="$(git config --show-scope --get-regexp '^(remote\..*\.(url|pushurl)|url\..*\.(insteadof|pushinsteadof)|http\..*\.extraheader|credential\..*\.helper)$' 2>/dev/null)" || rc=$?
    # Status 1 means no such entry. Anything else (git missing, unreadable config) is not safe.
    [[ "$rc" -eq 0 || "$rc" -eq 1 ]] || return 1
    while IFS= read -r line; do
        [[ -n "$line" ]] || continue
        scope="${line%%$'\t'*}"
        rest="${line#*$'\t'}"
        key="${rest%% *}"
        value="${rest#* }"
        if _sw_has_userinfo "$key" || _sw_has_userinfo "$value"; then
            echo "agent-exec: git config ($scope) has a username or password in the https URL of $(_sw_redact_key "$key"); remove the username from the https URL (git will use your credential helper), or use an SSH remote. Nothing is printed beyond this." >&2
            bad=1
        fi
    done <<<"$out"
    [[ "$bad" -eq 0 ]]
}

_sw_scrub_github_creds() {
    unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN \
        SHIPWRIGHT_FLEET_TOKEN SHIPWRIGHT_FLEET_TOKEN_FILE SHIPWRIGHT_PUSH_TOKEN
    # Everything that needs no I/O first, so a later failure still leaves the shell locked down.
    # An empty value resets each saved header or helper (global scope first).
    export GIT_TERMINAL_PROMPT=0 GH_CONFIG_DIR=/nonexistent/sw-no-gh-config
    export GIT_CONFIG_COUNT=4 \
        GIT_CONFIG_KEY_0=http.https://github.com/.extraheader GIT_CONFIG_VALUE_0='' \
        GIT_CONFIG_KEY_1=http.extraheader GIT_CONFIG_VALUE_1='' \
        GIT_CONFIG_KEY_2=credential.helper GIT_CONFIG_VALUE_2='' \
        GIT_CONFIG_KEY_3=credential.https://github.com.helper GIT_CONFIG_VALUE_3=''
    local remotes saved rc=0 line key n=4
    # A credential anywhere in the config (a remote URL, an insteadOf, a saved header) makes the agent
    # refuse to run: its key cannot be reset without copying the credential into the environment.
    _sw_refuse_creds_in_config || return 1
    remotes="$(git config --get-regexp '^remote\..*\.(url|pushurl)$' 2>/dev/null)" || rc=$?
    # Status 1 means no remote is configured. Anything else (git missing, unreadable config) is not safe.
    [[ "$rc" -eq 0 || "$rc" -eq 1 ]] || return 1
    local url
    while IFS= read -r line; do
        url="${line#* }"
        [[ -n "$url" ]] || continue
        export "GIT_CONFIG_KEY_$n=http.$url.extraheader" "GIT_CONFIG_VALUE_$n="
        n=$((n + 1))
        export "GIT_CONFIG_KEY_$n=credential.$url.helper" "GIT_CONFIG_VALUE_$n="
        n=$((n + 1))
    done <<<"$remotes"
    # Every saved header and helper the config holds, whatever its host or path scope (GHES, a
    # path-scoped extraheader, a header saved under a remote the repo no longer lists): each key is
    # reset by name. This is what makes the reset independent of the remote list.
    rc=0
    saved="$(git config --name-only --get-regexp '^(http|credential)\..*\.(extraheader|helper)$' 2>/dev/null)" || rc=$?
    [[ "$rc" -eq 0 || "$rc" -eq 1 ]] || return 1
    while IFS= read -r key; do
        [[ -n "$key" ]] || continue
        export "GIT_CONFIG_KEY_$n=$key" "GIT_CONFIG_VALUE_$n="
        n=$((n + 1))
    done <<<"$saved"
    export GIT_CONFIG_COUNT=$n
}

# sw_test_gate_scrub — drop credentials from the current shell and lock the gate down. Only inside
# a subshell: it refuses (returns 1) in the top-level shell, whose credentials the pipeline still
# needs. BASH_SUBSHELL guards against mistakes, not misuse (it can be assigned).
sw_test_gate_scrub() {
    if [[ "${BASH_SUBSHELL:-0}" -eq 0 ]]; then
        echo "sw_test_gate_scrub: call it inside a subshell: ( sw_test_gate_scrub && cmd )" >&2
        return 1
    fi
    export SHIPWRIGHT_IN_TEST_GATE=1
    export CURL_HOME=/nonexistent/sw-no-curl-home \
        NETRC=/nonexistent/sw-no-netrc \
        SSH_AUTH_SOCK=""
    unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
    # The pipeline's own run state is not the project's: a suite that inherits ARTIFACTS_DIR writes into
    # the trusted checkout (read-only under the jail), and SW_REQUIRE_CI or ISSUE_NUMBER change what
    # the code under test does. Tests see the environment they see on a developer machine.
    unset ARTIFACTS_DIR PIPELINE_CONTROL_DIR ISSUE_NUMBER ISSUE_LABELS COMPLETED_STAGES PIPELINE_JOB_ID SHIPWRIGHT_PIPELINE_ID \
        PIPELINE_ATTEMPTS PREDICTED_COST PREDICTED_ITERATIONS SW_TG_LOCKED_TESTS SW_REQUIRE_CI \
        CLAUDE_MODEL EFFORT_LEVEL_OVERRIDE FALLBACK_MODEL_OVERRIDE
    # The daemon names its state folder to the pipelines it starts. Shipwright's own suites took it for
    # theirs and booked made-up costs there: $4.48 for each test run, until the daily budget was "used up"
    # and the run stopped. The database URL also holds a password.
    unset SHIPWRIGHT_STATE_DIR SHIPWRIGHT_DATABASE_URL SHIPWRIGHT_MODE SW_PREPARE_ENV
    # Every PIPELINE_* and SW_LOOP_* variable is run state too: PIPELINE_FALLBACK_MODEL adds
    # --fallback-model to the build flags that sw-lib-models-test checks (run 46105916704).
    local _v
    for _v in $(compgen -e); do
        case "$_v" in PIPELINE_* | SW_LOOP_*) unset "$_v" ;; esac
    done
    _sw_scrub_github_creds || return 1
    # Empty temp dirs for gh and for the Claude CLI, removed when the subshell exits.
    local tmp_gh tmp_claude
    tmp_gh="$(mktemp -d "${TMPDIR:-/tmp}/sw-test-gate-gh.XXXXXX")" || return 1
    tmp_claude="$(mktemp -d "${TMPDIR:-/tmp}/sw-test-gate-claude.XXXXXX")" || { rm -rf "$tmp_gh"; return 1; }
    # shellcheck disable=SC2064  # expand now: the paths are fixed for this subshell
    trap "rm -rf '$tmp_gh' '$tmp_claude'" EXIT
    export GH_CONFIG_DIR="$tmp_gh" CLAUDE_CONFIG_DIR="$tmp_claude"
}

# sw_test_gate_env <cmd> [args...] — run cmd without credentials; returns its exit status.
# While SW_TEST_JAIL names a test sandbox (lib/test-sandbox.sh, ADR-0011), cmd also runs under the
# OS write jail for that sandbox, so it can write nothing outside it.
sw_test_gate_env() {
    if [[ -n "${SW_TEST_JAIL:-}" ]]; then
        # shellcheck source=lib/test-sandbox.sh
        source "$(dirname "${BASH_SOURCE[0]}")/test-sandbox.sh" || return 126
        ( sw_test_gate_scrub && test_sandbox_jail "$SW_TEST_JAIL" "$@" )
        return
    fi
    ( sw_test_gate_scrub && "$@" )
}

# sw_test_gate_run CMD [args...] — run the shell command string CMD (a configured test command, never
# issue, PR or model text) like sw_test_gate_env: the string goes to a script file, so it is neither
# eval'd nor passed to `bash -c`. args become $1, $2, ... of that script.
sw_test_gate_run() {
    local cmd="$1" f rc=0
    shift
    # Jailed, the script lives in the sandbox's own tmp, beside everything else the run may touch.
    local dir="${TMPDIR:-/tmp}"
    [[ -n "${SW_TEST_JAIL:-}" && -d "${SW_TEST_JAIL%/repo}/tmp" ]] && dir="${SW_TEST_JAIL%/repo}/tmp"
    f=$(mktemp "$dir/sw-test-cmd.XXXXXX") || return 1
    printf '%s\n' "$cmd" > "$f" || { rm -f "$f"; return 1; }
    sw_test_gate_env bash "$f" "$@" || rc=$?
    rm -f "$f"
    return "$rc"
}

# sw_test_gate_run_timeout SECS CMD [args...] — like sw_test_gate_run with a timeout wrapper.
sw_test_gate_run_timeout() {
    local secs="$1" cmd="$2" f rc=0
    shift 2
    local dir="${TMPDIR:-/tmp}"
    [[ -n "${SW_TEST_JAIL:-}" && -d "${SW_TEST_JAIL%/repo}/tmp" ]] && dir="${SW_TEST_JAIL%/repo}/tmp"
    f=$(mktemp "$dir/sw-test-cmd.XXXXXX") || return 1
    printf '%s\n' "$cmd" > "$f" || { rm -f "$f"; return 1; }
    if command -v timeout >/dev/null 2>&1; then
        sw_test_gate_env timeout "$secs" bash "$f" "$@" || rc=$?
    elif command -v gtimeout >/dev/null 2>&1; then
        sw_test_gate_env gtimeout "$secs" bash "$f" "$@" || rc=$?
    else
        sw_test_gate_env perl -e 'alarm shift; exec @ARGV' "$secs" bash "$f" "$@" || rc=$?
    fi
    rm -f "$f"
    return "$rc"
}
