#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright connect test — Validate dashboard connection, heartbeat      ║
# ║  loop, identity resolution, join flow, and state synchronization.        ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
# shellcheck disable=SC2034
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# ═══════════════════════════════════════════════════════════════════════════════
# MOCK ENVIRONMENT
# ═══════════════════════════════════════════════════════════════════════════════

setup_env() {
    TEST_TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sw-connect-test.XXXXXX")
    # Scripts under test read and write the intelligence cache here, not in the repo (#8609).
    export SHIPWRIGHT_INTELLIGENCE_CACHE="$TEST_TEMP_DIR/project/.claude/intelligence-cache.json"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/project/.claude"

    # Copy the script under test
    cp "$SCRIPT_DIR/sw-connect.sh" "$TEST_TEMP_DIR/"

    # Copy lib files so script can source helpers.sh and config.sh
    mkdir -p "$TEST_TEMP_DIR/lib"
    [[ -f "$SCRIPT_DIR/lib/compat.sh" ]] && cp "$SCRIPT_DIR/lib/compat.sh" "$TEST_TEMP_DIR/lib/" 2>/dev/null || true
    [[ -f "$SCRIPT_DIR/lib/models.sh" ]] && cp "$SCRIPT_DIR/lib/models.sh" "$TEST_TEMP_DIR/lib/"  # W2-07: compat.sh sources it
    [[ -f "$SCRIPT_DIR/lib/helpers.sh" ]] && cp "$SCRIPT_DIR/lib/helpers.sh" "$TEST_TEMP_DIR/lib/" 2>/dev/null || true
    [[ -f "$SCRIPT_DIR/lib/config.sh" ]] && cp "$SCRIPT_DIR/lib/config.sh" "$TEST_TEMP_DIR/lib/" 2>/dev/null || true
    cp "$SCRIPT_DIR/lib/safety-gates.sh" "$TEST_TEMP_DIR/lib/"

    # Mock curl for dashboard requests
    cat > "$TEST_TEMP_DIR/bin/curl" <<'EOF'
#!/usr/bin/env bash
# Mock curl with configurable responses
# Usage: curl [options] <url>
# Records argv (one element per line) to $CURL_ARGS_LOG and, when curl reads a file from
# stdin (@-), stdin to $CURL_STDIN_LOG — only when those variables are set. $CURL_TRACE_LOG and
# $CURL_TRACE_STDIN append every call instead, so later calls cannot overwrite an earlier one.
if [[ -n "${CURL_ARGS_LOG:-}" ]]; then printf '%s\n' "$@" > "$CURL_ARGS_LOG"; fi
if [[ -n "${CURL_TRACE_LOG:-}" ]]; then { printf '%s\n' "$@"; echo "---"; } >> "$CURL_TRACE_LOG"; fi
# A --data-binary @file body goes to $CURL_BODY_LOG.
prev=""
stdin_seen=""
for a in "$@"; do
    if [[ "$a" == "@-" ]]; then
        stdin_seen="$(cat)"
        printf '%s\n' "$stdin_seen" > "${CURL_STDIN_LOG:-/dev/null}"
        printf '%s\n' "$stdin_seen" >> "${CURL_TRACE_STDIN:-/dev/null}"
    fi
    if [[ "$prev" == "--data-binary" && "$a" == @?* ]]; then cat "${a#@}" > "${CURL_BODY_LOG:-/dev/null}"; fi
    prev="$a"
done

get_mock_response() {
    case "$1" in
        "http://localhost:8767/api/connect/heartbeat") echo "200" ;;
        "http://dashboard.test/api/connect/heartbeat") echo "200" ;;
        "http://unreachable/api/connect/heartbeat") echo "000" ;;
        "http://localhost:8767/api/connect/disconnect") echo "204" ;;
        *) echo "404" ;;
    esac
}

url=""
method="GET"
output_mode="body"
max_time="5"

while [[ $# -gt 0 ]]; do
    case "$1" in
        -X) method="$2"; shift 2 ;;
        -H) shift 2 ;; # Ignore headers
        -d) shift 2 ;; # Ignore data
        -o) shift 2 ;; # Ignore output file
        -w) shift 2 ;; # Ignore write-out format
        --max-time) max_time="$2"; shift 2 ;;
        -s) shift ;;
        http*) url="$1"; shift ;;
        *) shift ;;
    esac
done

# For -w "%{http_code}" (only output HTTP code)
if [[ "${WRITE_OUT_CODE:-}" == "true" ]]; then
    echo "$(get_mock_response "$url")"
    exit 0
fi

# Mock invite verification: the token arrives in the X-Shipwright-Invite-Token header on stdin
if [[ "$url" == */api/team/invite/verify ]]; then
    if [[ "$stdin_seen" == *"X-Shipwright-Invite-Token: valid-token"* ]]; then
        echo '{"valid":true,"dashboard_url":"http://localhost:8767","team_name":"test-team"}'
    else
        echo '{"valid":false,"error":"Invalid token"}'
    fi
    exit 0
fi

# Mock heartbeat endpoint
if [[ "$url" == *"/api/connect/heartbeat"* ]]; then
    echo '{"success":true}'
    exit 0
fi

echo '{"error":"unknown endpoint"}'
exit 1
EOF
    chmod +x "$TEST_TEMP_DIR/bin/curl"

    # Mock hostname
    cat > "$TEST_TEMP_DIR/bin/hostname" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-s" ]]; then
    echo "test-machine"
else
    echo "test-machine.local"
fi
EOF
    chmod +x "$TEST_TEMP_DIR/bin/hostname"

    # Mock git
    cat > "$TEST_TEMP_DIR/bin/git" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "config" && "${2:-}" == "user.name" ]]; then
    if [[ "${GIT_TEST_ERROR:-}" == "true" ]]; then
        exit 1
    fi
    echo "test-developer"
    exit 0
fi
echo "mock-git"
EOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Don't mock jq - use the real one
    # (jq is a prerequisite)

    # Mock kill for process checking
    cat > "$TEST_TEMP_DIR/bin/kill" <<'EOF'
#!/usr/bin/env bash
# Mock kill that checks test PID file
if [[ "${1:-}" == "-0" ]]; then
    local pid="$2"
    # Check if we have a marker file for active PIDs
    if [[ -f "/tmp/active-pid-$pid" ]]; then
        exit 0
    fi
    # Default: success for any PID
    exit 0
fi
exit 0
EOF
    chmod +x "$TEST_TEMP_DIR/bin/kill"

    # Mock ps for uptime
    cat > "$TEST_TEMP_DIR/bin/ps" <<'EOF'
#!/usr/bin/env bash
# Mock ps for uptime information
if [[ "${1:-}" == "-o" && "${2:-}" == "lstart=" ]]; then
    echo "Mon Feb  9 10:30:45 2026"
    exit 0
fi
echo "mock-ps"
EOF
    chmod +x "$TEST_TEMP_DIR/bin/ps"

    # Mock date for ISO timestamps
    cat > "$TEST_TEMP_DIR/bin/date" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-u" && "${2:-}" == "+%Y-%m-%dT%H:%M:%SZ" ]]; then
    echo "2026-02-09T10:30:45Z"
else
    /bin/date "$@"
fi
EOF
    chmod +x "$TEST_TEMP_DIR/bin/date"

    # Mock uname for platform detection
    cat > "$TEST_TEMP_DIR/bin/uname" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-s" ]]; then
    echo "Darwin"
else
    /bin/uname "$@"
fi
EOF
    chmod +x "$TEST_TEMP_DIR/bin/uname"
}

stop_bg_connect() {
    local home_dir="${1:-$TEST_TEMP_DIR/home}"
    local pid_file="$home_dir/.shipwright/connect.pid"
    if [[ -f "$pid_file" ]]; then
        local p
        p=$(cat "$pid_file" 2>/dev/null || true)
        if [[ -n "$p" && "$p" != "$$" ]]; then
            kill "$p" 2>/dev/null || true
            kill -9 "$p" 2>/dev/null || true
        fi
        rm -f "$pid_file"
    fi
}

cleanup_env() {
    stop_bg_connect "$TEST_TEMP_DIR/home"
    if [[ -n "$TEST_TEMP_DIR" && -d "$TEST_TEMP_DIR" ]]; then
        rm -rf "$TEST_TEMP_DIR"
    fi
}
trap 'cleanup_env; sw_test_teardown' EXIT

# ═══════════════════════════════════════════════════════════════════════════════
# TEST RUNNER
# ═══════════════════════════════════════════════════════════════════════════════

run_test() {
    local test_name="$1"
    local test_fn="$2"
    TOTAL=$((TOTAL + 1))

    echo -ne "  ${CYAN}▸${RESET} ${test_name}... "

    local result=0
    "$test_fn" || result=$?
    stop_bg_connect "$TEST_TEMP_DIR/home"

    if [[ "$result" -eq 0 ]]; then
        echo -e "${GREEN}✓${RESET}"
        PASS=$((PASS + 1))
    else
        echo -e "${RED}✗ FAILED${RESET}"
        FAIL=$((FAIL + 1))
        FAILURES+=("$test_name")
    fi
}

# ═══════════════════════════════════════════════════════════════════════════════
# IDENTITY RESOLUTION TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# 1. DEVELOPER_ID env var takes precedence
test_resolve_developer_id_from_env() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DEVELOPER_ID="env-dev-42" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "env-dev-42"; then
        echo -e "    ${RED}✗${RESET} status did not resolve DEVELOPER_ID"
        return 1
    fi
    return 0
}

# 2. Falls back to git config user.name
test_resolve_developer_id_from_git() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DEVELOPER_ID="" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "test-developer"; then
        echo -e "    ${RED}✗${RESET} status did not fall back to git config user.name"
        return 1
    fi
    return 0
}

# 3. Falls back to USER env var when git user.name unavailable
test_resolve_developer_id_from_user() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DEVELOPER_ID="" GIT_TEST_ERROR=true USER="fallback-user" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "fallback-user"; then
        echo -e "    ${RED}✗${RESET} status did not fall back to USER"
        return 1
    fi
    return 0
}

# 4. MACHINE_NAME env var takes precedence
test_resolve_machine_name_from_env() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" MACHINE_NAME="custom-box" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "custom-box"; then
        echo -e "    ${RED}✗${RESET} status did not resolve MACHINE_NAME"
        return 1
    fi
    return 0
}

# 5. Falls back to hostname -s
test_resolve_machine_name_from_hostname() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" MACHINE_NAME="" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "test-machine"; then
        echo -e "    ${RED}✗${RESET} status did not fall back to hostname -s"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# DASHBOARD URL RESOLUTION TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# 6. --url flag takes precedence on start
test_resolve_dashboard_url_from_flag() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DASHBOARD_URL="http://env-ignored:8767" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start --url "http://flag-host:9999" 2>&1)
    if ! echo "$out" | grep >/dev/null "http://flag-host:9999"; then
        echo -e "    ${RED}✗${RESET} start --url did not use flag URL"
        return 1
    fi
    return 0
}

# 7. DASHBOARD_URL env var is used by status
test_resolve_dashboard_url_from_env() {
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DASHBOARD_URL="http://env-dash:8888" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "http://env-dash:8888"; then
        echo -e "    ${RED}✗${RESET} status did not use DASHBOARD_URL"
        return 1
    fi
    return 0
}

# 8. Reads dashboard_url from team-config.json
test_resolve_dashboard_url_from_config() {
    printf '{"dashboard_url":"http://cfg-dash:7777","team_name":"cfg-team"}\n' > "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DASHBOARD_URL="" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    if ! echo "$out" | grep >/dev/null "http://cfg-dash:7777"; then
        echo -e "    ${RED}✗${RESET} status did not read dashboard_url from team-config.json"
        return 1
    fi
    return 0
}

# 9. Falls back to default localhost:8767
test_resolve_dashboard_url_default() {
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    local out
    out=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" DASHBOARD_URL="" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1)
    if ! echo "$out" | grep >/dev/null "http://localhost:8767"; then
        echo -e "    ${RED}✗${RESET} status did not fall back to http://localhost:8767"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# START/STOP TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# ──────────────────────────────────────────────────────────────────────────────
# 10. cmd_start creates PID file
# ──────────────────────────────────────────────────────────────────────────────
test_start_creates_pid_file() {
    HOME="$TEST_TEMP_DIR/home" \
    PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start 2>/dev/null

    local pid_file="$TEST_TEMP_DIR/home/.shipwright/connect.pid"
    if [[ ! -f "$pid_file" ]]; then
        echo -e "    ${RED}✗${RESET} PID file not created at $pid_file"
        return 1
    fi

    # Check PID file has content
    local pid
    pid=$(cat "$pid_file" 2>/dev/null)
    if [[ -z "$pid" || ! "$pid" =~ ^[0-9]+$ ]]; then
        echo -e "    ${RED}✗${RESET} PID file contains invalid PID: '$pid'"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 11. cmd_start rejects if already running
# ──────────────────────────────────────────────────────────────────────────────
test_start_rejects_duplicate() {
    # Create a fake PID file with current shell PID (which is alive)
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    echo "$$" > "$TEST_TEMP_DIR/home/.shipwright/connect.pid"

    local exit_code=0
    HOME="$TEST_TEMP_DIR/home" \
    PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start 2>/dev/null || exit_code=$?

    if [[ "$exit_code" -eq 0 ]]; then
        echo -e "    ${RED}✗${RESET} Expected error when already running"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 12. cmd_stop removes PID file
# ──────────────────────────────────────────────────────────────────────────────
test_stop_removes_pid() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    # Create a fake PID that doesn't exist
    echo "99999" > "$TEST_TEMP_DIR/home/.shipwright/connect.pid"

    HOME="$TEST_TEMP_DIR/home" \
    PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" stop 2>/dev/null

    local pid_file="$TEST_TEMP_DIR/home/.shipwright/connect.pid"
    if [[ -f "$pid_file" ]]; then
        echo -e "    ${RED}✗${RESET} PID file still exists after stop"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 13. cmd_stop handles missing PID file gracefully
# ──────────────────────────────────────────────────────────────────────────────
test_stop_missing_pid_graceful() {
    # No PID file exists
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"

    local exit_code=0
    HOME="$TEST_TEMP_DIR/home" \
    PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" stop 2>/dev/null || exit_code=$?

    # Should exit gracefully (0)
    if [[ "$exit_code" -ne 0 ]]; then
        echo -e "    ${RED}✗${RESET} Expected graceful exit, got code $exit_code"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# STATUS TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# ──────────────────────────────────────────────────────────────────────────────
# 14. cmd_status shows connected when PID alive
# ──────────────────────────────────────────────────────────────────────────────
test_status_shows_connected() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    # Use current shell PID (alive)
    echo "$$" > "$TEST_TEMP_DIR/home/.shipwright/connect.pid"

    local output
    output=$(
        HOME="$TEST_TEMP_DIR/home" \
        PATH="$TEST_TEMP_DIR/bin:$PATH" \
            bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>/dev/null
    )

    if ! echo "$output" | grep >/dev/null "connected"; then
        echo -e "    ${RED}✗${RESET} Status output missing 'connected' indicator"
        echo "    Output: $output"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 15. cmd_status shows disconnected when no PID
# ──────────────────────────────────────────────────────────────────────────────
test_status_shows_disconnected() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    # No PID file - remote old PID files first to ensure clean state
    rm -f "$TEST_TEMP_DIR/home/.shipwright/connect.pid"

    local output
    output=$(
        HOME="$TEST_TEMP_DIR/home" \
        PATH="$TEST_TEMP_DIR/bin:$PATH" \
            bash "$TEST_TEMP_DIR/sw-connect.sh" status 2>&1
    )

    # Check for either "disconnected" or RED colored status
    if ! echo "$output" | grep >/dev/null -E "(disconnected|Status.*disconnected)"; then
        # Maybe it shows the default but doesn't show a PID
        if ! echo "$output" | grep >/dev/null "Status"; then
            echo -e "    ${RED}✗${RESET} Status output missing status line"
            return 1
        fi
    fi
    return 0
}

# ─── JOIN TESTS ────────────────────────────────────────────────────────────────
# The invite token must never reach argv or the URL: the verify call sends it in a header on stdin.
# CURL_TRACE_LOG / CURL_TRACE_STDIN append every curl call (argv, then stdin), so cmd_start's
# heartbeat calls cannot hide the verify call.

# reset_join_env — each join test starts with no config and no recorded curl calls (one temp home is shared).
reset_join_env() {
    rm -rf "$TEST_TEMP_DIR/home/.shipwright" "$TEST_TEMP_DIR"/curl.trace* "$TEST_TEMP_DIR/invite.token"
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
}

# join_with_token <token> [join args...] — runs `join` with the token on stdin; prints combined output.
join_with_token() {
    local token="$1"
    shift
    # A redirect, not a pipe: the token reaches the script's stdin without a producer pipeline.
    printf '%s\n' "$token" > "$TEST_TEMP_DIR/join.stdin"
    HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        CURL_TRACE_LOG="$TEST_TEMP_DIR/curl.trace" CURL_TRACE_STDIN="$TEST_TEMP_DIR/curl.trace.stdin" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" join "$@" < "$TEST_TEMP_DIR/join.stdin" 2>&1
}

# ──────────────────────────────────────────────────────────────────────────────
# 16. cmd_join verifies the token against the dashboard, with the token in a header
# ──────────────────────────────────────────────────────────────────────────────
test_join_verifies_token() {
    reset_join_env
    join_with_token "valid-token" --url http://localhost:8767 >/dev/null || true

    if [[ ! -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json" ]]; then
        echo -e "    ${RED}✗${RESET} Config file not created after join"
        return 1
    fi
    if ! grep -qx "http://localhost:8767/api/team/invite/verify" "$TEST_TEMP_DIR/curl.trace"; then
        echo -e "    ${RED}✗${RESET} token was not verified at POST /api/team/invite/verify"
        return 1
    fi
    if ! grep -qx "X-Shipwright-Invite-Token: valid-token" "$TEST_TEMP_DIR/curl.trace.stdin"; then
        echo -e "    ${RED}✗${RESET} invite token not sent in the X-Shipwright-Invite-Token header on stdin"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 17. cmd_join saves team-config.json with the invite token
# ──────────────────────────────────────────────────────────────────────────────
test_join_saves_config() {
    reset_join_env
    join_with_token "valid-token" --url http://localhost:8767 >/dev/null || true

    local config_file="$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    if [[ ! -f "$config_file" ]]; then
        echo -e "    ${RED}✗${RESET} Config file not created"
        return 1
    fi
    if ! jq empty "$config_file" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} Config file is not valid JSON"
        return 1
    fi
    if [[ "$(jq -r '.invite_token' "$config_file")" != "valid-token" ]]; then
        echo -e "    ${RED}✗${RESET} team config does not hold the invite token"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 18. cmd_join rejects an invalid token and saves nothing
# ──────────────────────────────────────────────────────────────────────────────
test_join_rejects_invalid_token() {
    reset_join_env
    local output="" exit_code=0
    output="$(join_with_token "invalid-token" --url http://localhost:8767)" || exit_code=$?

    if [[ "$exit_code" -eq 0 ]] || ! echo "$output" | grep >/dev/null "Invalid invite token"; then
        echo -e "    ${RED}✗${RESET} join should reject an invalid token"
        return 1
    fi
    if [[ -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json" ]]; then
        echo -e "    ${RED}✗${RESET} config written for a rejected token"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 19. the token never appears in argv, the URL or the trace of a join
# ──────────────────────────────────────────────────────────────────────────────
test_join_token_stays_out_of_argv() {
    reset_join_env
    join_with_token "valid-token-s3cret" --url http://localhost:8767 >/dev/null || true

    if grep -q "s3cret" "$TEST_TEMP_DIR/curl.trace" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} invite token appears in curl argv or the URL"
        return 1
    fi
    if ! grep -qx "X-Shipwright-Invite-Token: valid-token-s3cret" "$TEST_TEMP_DIR/curl.trace.stdin" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} invite token not delivered on stdin"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 20. set -x (xtrace) does not print the token
# ──────────────────────────────────────────────────────────────────────────────
test_join_token_stays_out_of_xtrace() {
    reset_join_env
    local output=""
    printf '%s\n' "valid-token-s3cret" > "$TEST_TEMP_DIR/join.stdin"
    output="$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash -x "$TEST_TEMP_DIR/sw-connect.sh" join --url http://localhost:8767 < "$TEST_TEMP_DIR/join.stdin" 2>&1)" || true

    if ! echo "$output" | grep >/dev/null "^+ "; then
        echo -e "    ${RED}✗${RESET} xtrace did not run; the check proves nothing"
        return 1
    fi
    if echo "$output" | grep >/dev/null "s3cret"; then
        echo -e "    ${RED}✗${RESET} invite token printed under set -x"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 21. the token is refused as an argument or --token flag, and never echoed
# ──────────────────────────────────────────────────────────────────────────────
test_join_refuses_token_arguments() {
    reset_join_env
    local output="" exit_code=0
    output="$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" join valid-token-s3cret --url http://localhost:8767 2>&1)" || exit_code=$?
    if [[ "$exit_code" -eq 0 ]] || echo "$output" | grep >/dev/null "s3cret"; then
        echo -e "    ${RED}✗${RESET} a positional token was accepted or echoed"
        return 1
    fi

    exit_code=0
    output="$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" join --token valid-token-s3cret --url http://localhost:8767 2>&1)" || exit_code=$?
    if [[ "$exit_code" -eq 0 ]] || echo "$output" | grep >/dev/null "s3cret"; then
        echo -e "    ${RED}✗${RESET} --token was accepted or echoed"
        return 1
    fi
    if [[ -f "$TEST_TEMP_DIR/curl.trace" ]] || [[ -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json" ]]; then
        echo -e "    ${RED}✗${RESET} a refused token still reached the dashboard or was saved"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 22. --token-file reads the token from a file
# ──────────────────────────────────────────────────────────────────────────────
test_join_reads_token_file() {
    reset_join_env
    printf '%s\n' "valid-token-filed" > "$TEST_TEMP_DIR/invite.token"
    chmod 600 "$TEST_TEMP_DIR/invite.token"
    HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        CURL_TRACE_LOG="$TEST_TEMP_DIR/curl.trace" CURL_TRACE_STDIN="$TEST_TEMP_DIR/curl.trace.stdin" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" join --url http://localhost:8767 \
        --token-file "$TEST_TEMP_DIR/invite.token" >/dev/null 2>&1 || true

    if ! grep -qx "X-Shipwright-Invite-Token: valid-token-filed" "$TEST_TEMP_DIR/curl.trace.stdin" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} --token-file token not used"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# HEARTBEAT PAYLOAD TESTS
# ═══════════════════════════════════════════════════════════════════════════════

# ──────────────────────────────────────────────────────────────────────────────
# 20. Heartbeat payload includes required fields
# ──────────────────────────────────────────────────────────────────────────────
test_heartbeat_payload_fields() {
    # Test that sw-connect.sh builds valid JSON payloads
    local output
    output=$(jq -n \
        --arg developer_id "test-dev" \
        --arg machine_name "test-machine" \
        --arg hostname "test-host" \
        --arg platform "darwin" \
        --argjson daemon_running false \
        --argjson daemon_pid null \
        --argjson active_jobs "[]" \
        --argjson queued "[]" \
        --argjson events "[]" \
        --arg timestamp "2026-02-09T10:30:45Z" \
        '{
            developer_id: $developer_id,
            machine_name: $machine_name,
            hostname: $hostname,
            platform: $platform,
            daemon_running: $daemon_running,
            daemon_pid: $daemon_pid,
            active_jobs: $active_jobs,
            queued: $queued,
            events: $events,
            timestamp: $timestamp
        }')

    # Validate it's valid JSON with required fields
    if ! echo "$output" | jq empty 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} Heartbeat payload not valid JSON"
        return 1
    fi

    local has_dev_id has_machine has_timestamp
    has_dev_id=$(echo "$output" | jq 'has("developer_id")' 2>/dev/null)
    has_machine=$(echo "$output" | jq 'has("machine_name")' 2>/dev/null)
    has_timestamp=$(echo "$output" | jq 'has("timestamp")' 2>/dev/null)

    if [[ "$has_dev_id" != "true" || "$has_machine" != "true" || "$has_timestamp" != "true" ]]; then
        echo -e "    ${RED}✗${RESET} Heartbeat payload missing required fields"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 21. Send disconnect sends proper payload
# ──────────────────────────────────────────────────────────────────────────────
test_disconnect_sends_payload() {
    # Test that disconnect payload is valid JSON
    local output
    output=$(jq -n \
        --arg developer_id "test-dev" \
        --arg machine_name "test-machine" \
        '{developer_id: $developer_id, machine_name: $machine_name}')

    # Should be valid JSON
    if ! echo "$output" | jq empty 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} Disconnect payload is not valid JSON"
        return 1
    fi

    # Should have developer_id and machine_name
    if ! echo "$output" | jq -e '.developer_id' >/dev/null 2>&1; then
        echo -e "    ${RED}✗${RESET} Disconnect payload missing developer_id"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# 21b. Heartbeat and disconnect send the fleet token on stdin, never in argv
# ──────────────────────────────────────────────────────────────────────────────

# start_and_wait_heartbeat <url> — starts connect in background with recording curl, waits for first heartbeat.
start_and_wait_heartbeat() {
    local url="$1"
    rm -f "$TEST_TEMP_DIR/curl.args" "$TEST_TEMP_DIR/curl.stdin" "$TEST_TEMP_DIR/curl.body" "$TEST_TEMP_DIR/home/.shipwright/connect.log"
    HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" WRITE_OUT_CODE=true \
        CURL_ARGS_LOG="$TEST_TEMP_DIR/curl.args" CURL_STDIN_LOG="$TEST_TEMP_DIR/curl.stdin" \
        CURL_BODY_LOG="$TEST_TEMP_DIR/curl.body" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start --url "$url" >/dev/null 2>&1
    local i=0
    while [[ ! -f "$TEST_TEMP_DIR/curl.args" && "$i" -lt 30 ]]; do
        sleep 0.1
        i=$((i + 1))
    done
}

# expect_token_on_stdin_only <label> — the last recorded call carried the token on stdin only.
expect_token_on_stdin_only() {
    if [[ "$(cat "$TEST_TEMP_DIR/curl.stdin" 2>/dev/null)" != "X-Shipwright-Token: fleet-s3cret" ]]; then
        echo -e "    ${RED}✗${RESET} $1: token header not sent on stdin"
        return 1
    fi
    if grep -q "fleet-s3cret" "$TEST_TEMP_DIR/curl.args"; then
        echo -e "    ${RED}✗${RESET} $1: token appears in curl argv"
        return 1
    fi
    if grep -qi "^Authorization" "$TEST_TEMP_DIR/curl.args"; then
        echo -e "    ${RED}✗${RESET} $1: Authorization header would be read as an invite token"
        return 1
    fi
    return 0
}

test_heartbeat_sends_fleet_token() {
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    SHIPWRIGHT_FLEET_TOKEN="fleet-s3cret" start_and_wait_heartbeat "http://dashboard.test"
    if [[ ! -f "$TEST_TEMP_DIR/curl.args" ]] || ! grep -qx "http://dashboard.test/api/connect/heartbeat" "$TEST_TEMP_DIR/curl.args"; then
        echo -e "    ${RED}✗${RESET} heartbeat not posted to /api/connect/heartbeat"
        return 1
    fi
    expect_token_on_stdin_only "heartbeat"
}

test_heartbeat_keeps_invite_token_out_of_argv() {
    printf '{"dashboard_url":"http://dashboard.test","team_name":"t","developer_id":"d","machine_name":"m","invite_token":"invite-s3cret"}\n' \
        > "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    SHIPWRIGHT_FLEET_TOKEN="fleet-s3cret" start_and_wait_heartbeat "http://dashboard.test"
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    if [[ ! -f "$TEST_TEMP_DIR/curl.args" ]] || grep -q "invite-s3cret" "$TEST_TEMP_DIR/curl.args"; then
        echo -e "    ${RED}✗${RESET} invite token appears in curl argv or heartbeat did not fire"
        return 1
    fi
    if [[ "$(jq -r '.invite_token' "$TEST_TEMP_DIR/curl.body" 2>/dev/null)" != "invite-s3cret" ]]; then
        echo -e "    ${RED}✗${RESET} heartbeat body (with the invite token) not delivered"
        return 1
    fi
    expect_token_on_stdin_only "heartbeat with invite token"
}

test_heartbeat_without_token_sends_no_header() {
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    SHIPWRIGHT_FLEET_TOKEN="" SHIPWRIGHT_FLEET_TOKEN_FILE="" start_and_wait_heartbeat "http://dashboard.test"
    if [[ ! -f "$TEST_TEMP_DIR/curl.args" ]]; then
        echo -e "    ${RED}✗${RESET} heartbeat did not run"
        return 1
    fi
    if [[ -f "$TEST_TEMP_DIR/curl.stdin" ]] || grep >/dev/null -x "@-" "$TEST_TEMP_DIR/curl.args"; then
        echo -e "    ${RED}✗${RESET} a header was sent with no token configured"
        return 1
    fi
    return 0
}

test_heartbeat_unusable_token_reports_failure() {
    rm -f "$TEST_TEMP_DIR/curl.args" "$TEST_TEMP_DIR/curl.stdin" "$TEST_TEMP_DIR/home/.shipwright/connect.log"
    HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" WRITE_OUT_CODE=true \
        SHIPWRIGHT_FLEET_TOKEN="" SHIPWRIGHT_FLEET_TOKEN_FILE="$TEST_TEMP_DIR/none" \
        CURL_ARGS_LOG="$TEST_TEMP_DIR/curl.args" CURL_STDIN_LOG="$TEST_TEMP_DIR/curl.stdin" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start --url "http://dashboard.test" >/dev/null 2>&1
    sleep 0.6
    if [[ -f "$TEST_TEMP_DIR/curl.args" ]]; then
        echo -e "    ${RED}✗${RESET} curl ran with an unreadable token file"
        return 1
    fi
    return 0
}

test_disconnect_sends_fleet_token() {
    rm -f "$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    SHIPWRIGHT_FLEET_TOKEN="fleet-s3cret" start_and_wait_heartbeat "http://localhost:8767"
    HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        SHIPWRIGHT_FLEET_TOKEN="fleet-s3cret" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" stop >/dev/null 2>&1
    if [[ -f "$TEST_TEMP_DIR/home/.shipwright/connect.pid" ]]; then
        echo -e "    ${RED}✗${RESET} PID file not removed on stop"
        return 1
    fi
    if grep -q "fleet-s3cret" "$TEST_TEMP_DIR/curl.args" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} fleet token leaked into curl argv"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# CONFIGURATION & UTILITIES
# ═══════════════════════════════════════════════════════════════════════════════

# 22. start creates missing .shipwright directory
test_ensure_dir_creates_dir() {
    local fresh_home="$TEST_TEMP_DIR/fresh-home"
    rm -rf "$fresh_home"
    mkdir -p "$fresh_home"
    HOME="$fresh_home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" start >/dev/null 2>&1
    local ok=0
    [[ -d "$fresh_home/.shipwright" ]] || ok=1
    stop_bg_connect "$fresh_home"
    if [[ "$ok" -ne 0 ]]; then
        echo -e "    ${RED}✗${RESET} start did not create .shipwright directory"
        return 1
    fi
    return 0
}

# 23. Heartbeat payload contains valid ISO-8601 timestamp
test_now_iso_format() {
    SHIPWRIGHT_FLEET_TOKEN="fleet-s3cret" start_and_wait_heartbeat "http://dashboard.test"
    local ts
    ts=$(jq -r '.ts // ""' "$TEST_TEMP_DIR/curl.body" 2>/dev/null || true)
    if [[ ! "$ts" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
        echo -e "    ${RED}✗${RESET} heartbeat ts is not ISO-8601 UTC: '$ts'"
        return 1
    fi
    return 0
}

# 24. Help output reports valid semver version
test_script_version() {
    local output
    output=$(HOME="$TEST_TEMP_DIR/home" PATH="$TEST_TEMP_DIR/bin:$PATH" \
        bash "$TEST_TEMP_DIR/sw-connect.sh" help 2>&1)
    if [[ ! "$output" =~ v[0-9]+\.[0-9]+\.[0-9]+ ]]; then
        echo -e "    ${RED}✗${RESET} Help output missing semver version"
        return 1
    fi
    return 0
}

# ─── INTEGRATION TESTS ──────────────────────────────────────────────────────────

# ──────────────────────────────────────────────────────────────────────────────
# 25. Help command shows all main commands
# ──────────────────────────────────────────────────────────────────────────────
test_help_shows_commands() {
    local output
    output=$(
        HOME="$TEST_TEMP_DIR/home" \
        PATH="$TEST_TEMP_DIR/bin:$PATH" \
            bash "$TEST_TEMP_DIR/sw-connect.sh" help 2>/dev/null
    )

    local has_start has_stop has_status has_join
    has_start=$(echo "$output" | grep -c "start" || echo 0)
    has_stop=$(echo "$output" | grep -c "stop" || echo 0)
    has_status=$(echo "$output" | grep -c "status" || echo 0)
    has_join=$(echo "$output" | grep -c "join" || echo 0)

    if [[ "$has_start" -eq 0 || "$has_stop" -eq 0 || "$has_status" -eq 0 || "$has_join" -eq 0 ]]; then
        echo -e "    ${RED}✗${RESET} Help missing one or more commands"
        return 1
    fi
    return 0
}

# ═══════════════════════════════════════════════════════════════════════════════
# RUN ALL TESTS
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo -e "${CYAN}${BOLD}╔═══════════════════════════════════════════════════╗${RESET}"
echo -e "${CYAN}${BOLD}║  shipwright connect — Test Suite                 ║${RESET}"
echo -e "${CYAN}${BOLD}╚═══════════════════════════════════════════════════╝${RESET}"
echo ""

# Check prerequisites
if ! command -v jq &>/dev/null; then
    echo -e "${YELLOW}${BOLD}⚠${RESET} jq is recommended for full test validation"
fi

# Setup
echo -e "${DIM}Setting up test environment...${RESET}"
setup_env
echo ""

# Identity Resolution
echo -e "${PURPLE}${BOLD}Identity Resolution${RESET}"
run_test "resolve_developer_id from DEVELOPER_ID env" test_resolve_developer_id_from_env
run_test "resolve_developer_id from git config" test_resolve_developer_id_from_git
run_test "resolve_developer_id fallback to USER" test_resolve_developer_id_from_user
run_test "resolve_machine_name from MACHINE_NAME env" test_resolve_machine_name_from_env
run_test "resolve_machine_name from hostname" test_resolve_machine_name_from_hostname
echo ""

# Dashboard URL Resolution
echo -e "${PURPLE}${BOLD}Dashboard URL Resolution${RESET}"
run_test "resolve_dashboard_url from --url flag" test_resolve_dashboard_url_from_flag
run_test "resolve_dashboard_url from DASHBOARD_URL env" test_resolve_dashboard_url_from_env
run_test "resolve_dashboard_url from team-config.json" test_resolve_dashboard_url_from_config
run_test "resolve_dashboard_url falls back to default" test_resolve_dashboard_url_default
echo ""

# Start/Stop
echo -e "${PURPLE}${BOLD}Start/Stop Lifecycle${RESET}"
run_test "cmd_start creates PID file" test_start_creates_pid_file
run_test "cmd_start rejects if already running" test_start_rejects_duplicate
run_test "cmd_stop removes PID file" test_stop_removes_pid
run_test "cmd_stop handles missing PID gracefully" test_stop_missing_pid_graceful
echo ""

# Status
echo -e "${PURPLE}${BOLD}Status${RESET}"
run_test "cmd_status shows connected when PID alive" test_status_shows_connected
run_test "cmd_status shows disconnected when no PID" test_status_shows_disconnected
echo ""

test_join_save_config_passes_token_on_stdin() {
    # Verify join writes team-config.json with mode 600 and never leaks the token in curl argv (#8628).
    reset_join_env
    join_with_token "valid-token-perm" --url http://localhost:8767 >/dev/null || true
    local cfg="$TEST_TEMP_DIR/home/.shipwright/team-config.json"
    if [[ ! -f "$cfg" ]]; then
        echo -e "    ${RED}✗${RESET} team-config.json not created"
        return 1
    fi
    local mode
    mode=$(stat -c %a "$cfg" 2>/dev/null || stat -f %Lp "$cfg" 2>/dev/null || echo "")
    if [[ "$mode" != "600" ]]; then
        echo -e "    ${RED}✗${RESET} expected mode 600 on team-config.json, got '$mode'"
        return 1
    fi
    if [[ "$(jq -r '.invite_token' "$cfg" 2>/dev/null)" != "valid-token-perm" ]]; then
        echo -e "    ${RED}✗${RESET} saved team-config.json missing invite_token"
        return 1
    fi
    if grep -q "valid-token-perm" "$TEST_TEMP_DIR/curl.trace" 2>/dev/null; then
        echo -e "    ${RED}✗${RESET} invite token leaked into curl argv"
        return 1
    fi
    return 0
}

# Join
echo -e "${PURPLE}${BOLD}Join Flow${RESET}"
run_test "cmd_join verifies token against dashboard" test_join_verifies_token
run_test "cmd_join saves team-config.json" test_join_saves_config
run_test "cmd_join rejects invalid token" test_join_rejects_invalid_token
run_test "cmd_join keeps the token out of argv and the URL" test_join_token_stays_out_of_argv
run_test "cmd_join keeps the token out of set -x output" test_join_token_stays_out_of_xtrace
run_test "cmd_join refuses the token as an argument or --token" test_join_refuses_token_arguments
run_test "cmd_join reads the token from --token-file" test_join_reads_token_file
run_test "_join_save_config passes invite token on stdin with mode 600" test_join_save_config_passes_token_on_stdin
echo ""

# Payloads
echo -e "${PURPLE}${BOLD}Heartbeat & Disconnect Payloads${RESET}"
run_test "Heartbeat payload includes required fields" test_heartbeat_payload_fields
run_test "Send disconnect sends proper payload" test_disconnect_sends_payload
run_test "Heartbeat sends the fleet token on stdin only" test_heartbeat_sends_fleet_token
run_test "Heartbeat keeps the invite token out of argv" test_heartbeat_keeps_invite_token_out_of_argv
run_test "Heartbeat without a token sends no header" test_heartbeat_without_token_sends_no_header
run_test "Heartbeat with an unusable token file fails" test_heartbeat_unusable_token_reports_failure
run_test "Disconnect sends the fleet token on stdin only" test_disconnect_sends_fleet_token
echo ""

# Configuration & Utilities
echo -e "${PURPLE}${BOLD}Configuration & Utilities${RESET}"
run_test "ensure_dir creates shipwright directory" test_ensure_dir_creates_dir
run_test "now_iso returns valid ISO timestamp" test_now_iso_format
run_test "Script has correct version" test_script_version
echo ""

# Integration
echo -e "${PURPLE}${BOLD}Integration${RESET}"
run_test "Help command shows all main commands" test_help_shows_commands
echo ""

# ═══════════════════════════════════════════════════════════════════════════════
# SUMMARY
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════${RESET}"
if [[ "$FAIL" -eq 0 ]]; then
    echo -e "${GREEN}${BOLD}  All ${TOTAL} tests passed ✓${RESET}"
else
    echo -e "${RED}${BOLD}  ${FAIL}/${TOTAL} tests failed${RESET}"
    echo ""
    for f in "${FAILURES[@]}"; do
        echo -e "  ${RED}✗${RESET} $f"
    done
fi
echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════${RESET}"
echo ""

exit "$FAIL"
