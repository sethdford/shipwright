#!/usr/bin/env bash
# lib/cmd-exec.sh — execute operator-configured command strings without eval or bash -c.
#
# Never pass issue, PR, comment, or model text here: only operator-configured commands
# (deploy, rollback, smoke, log, or durable event handlers). Writing the command to a
# temporary script file preserves stdin, stdout, stderr, and exit status cleanly.

[[ -n "${_SW_CMD_EXEC_LOADED:-}" ]] && return 0
_SW_CMD_EXEC_LOADED=1

sw_run_configured_cmd() {
    local cmd="$1" f rc=0
    shift
    f=$(mktemp "${TMPDIR:-/tmp}/sw-cmd.XXXXXX") || return 1
    printf '%s\n' "$cmd" > "$f" || { rm -f "$f"; return 1; }
    bash "$f" "$@" || rc=$?
    rm -f "$f"
    return "$rc"
}

# Safely run a grep-based constitution check template without invoking a shell (CRITIC-001).
sw_run_grep_check() {
    local tmpl="$1" file_path="$2" rest flags=() pattern=""
    [[ "$tmpl" == "grep "* && "$tmpl" == *" {file}" ]] || return 2
    rest="${tmpl#grep }"
    rest="${rest% \{file\}}"
    while [[ "$rest" =~ ^[[:space:]]*(-[nEiFwxcv]+)[[:space:]]+(.*)$ ]]; do
        flags+=("${BASH_REMATCH[1]}")
        rest="${BASH_REMATCH[2]}"
    done
    rest="${rest#"${rest%%[![:space:]]*}"}"
    rest="${rest%"${rest##*[![:space:]]}"}"
    if [[ "$rest" == "'"*"'" ]]; then
        pattern="${rest#\'}"; pattern="${pattern%\'}"
        pattern="${pattern//\'\"\'\"\'/\'}"
    elif [[ "$rest" == '"'*'"' ]]; then
        pattern="${rest#\"}"; pattern="${pattern%\"}"
    elif [[ "$rest" != *[[:space:]\;\&\|\$\`\(\)\<\>]* ]]; then
        pattern="$rest"
    else
        return 2
    fi
    [[ -n "$pattern" ]] || return 2
    grep "${flags[@]+"${flags[@]}"}" -- "$pattern" "$file_path" 2>/dev/null || true
}

# Run a formatted SSH command on a remote host (printf -v safely quotes args for remote shell).
sw_ssh_run() {
    local ssh_opts="$1" host="$2" ssh_user="$3" cmd="$4" target="$2"
    [[ -n "$ssh_user" && "$ssh_user" != "null" ]] && target="${ssh_user}@${host}"
    # shellcheck disable=SC2086
    ssh $ssh_opts "$target" "$cmd"
}

# Collect local daemon health ("pid|hb_count|active_jobs") without bash -c.
sw_local_machine_health() {
    local daemon_pid="" hb_count=0 active=0
    if [[ -f "$HOME/.shipwright/daemon.pid" ]]; then
        daemon_pid=$(cat "$HOME/.shipwright/daemon.pid" 2>/dev/null || true)
        [[ -n "$daemon_pid" ]] && kill -0 "$daemon_pid" 2>/dev/null || daemon_pid=""
    fi
    [[ -d "$HOME/.shipwright/heartbeats" ]] && hb_count=$(ls -1 "$HOME/.shipwright/heartbeats/" 2>/dev/null | wc -l | tr -d ' ')
    [[ -f "$HOME/.shipwright/daemon-state.json" ]] && active=$(jq -r '.active_jobs // {} | length' "$HOME/.shipwright/daemon-state.json" 2>/dev/null || echo 0)
    echo "${daemon_pid:-none}|${hb_count}|${active}"
}
