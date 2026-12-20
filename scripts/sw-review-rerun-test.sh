#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright review-rerun test — SHA-deduped rerun comment writer         ║
# ║  Tests: get_rerun_marker, rerun_already_requested, request_rerun,         ║
# ║  check_rerun_state, missing issue number, gh failures                     ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=lib/test-helpers.sh
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

CYAN='\033[38;2;0;212;255m'
PURPLE='\033[38;2;124;58;237m'
GREEN='\033[38;2;74;222;128m'
RED='\033[38;2;248;113;113m'
DIM='\033[2m'
BOLD='\033[1m'
RESET='\033[0m'

PASS=0
FAIL=0
TOTAL=0
FAILURES=()
TEMP_DIR=""

# ═══════════════════════════════════════════════════════════════════════════════
# ENVIRONMENT
# ═══════════════════════════════════════════════════════════════════════════════

setup_env() {
    TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sw-review-rerun-test.XXXXXX")
    mkdir -p "$TEMP_DIR/home/.shipwright"
    mkdir -p "$TEMP_DIR/bin"
    mkdir -p "$TEMP_DIR/config"
    mkdir -p "$REPO_DIR/config"  # Ensure config exists for policy.json

    # Back up policy.json so tests that delete it don't destroy the real config
    if [[ -f "$REPO_DIR/config/policy.json" ]]; then
        cp "$REPO_DIR/config/policy.json" "$TEMP_DIR/policy.json.bak"
    fi

    # Mock gh — gh pr view uses --jq '.comments[].body' so we output that directly
    cat > "$TEMP_DIR/bin/gh" <<'GH_EOF'
#!/usr/bin/env bash
echo "$*" >> "${GH_CALLS_FILE:-/dev/null}" 2>/dev/null || true
if [[ "${MOCK_GH_FAIL:-0}" == "1" ]]; then
    echo "gh: failed" >&2
    exit 1
fi
case "${1:-}" in
    pr)
        case "${2:-}" in
            view)
                # Third arg is pr number (gh pr view N); if empty, check_rerun_state fails
                if [[ -z "${3:-}" ]]; then
                    printf ''
                    exit 0
                fi
                # gh pr view N --json comments --jq '.comments[].body' or --jq '.headRefOid'
                if grep -q "headRefOid" <<< "$*" 2>/dev/null; then
                    printf '%s' "${MOCK_GH_HEAD_SHA:-abc123def}"
                elif [[ -n "${MOCK_GH_PR_VIEW_BODIES:-}" ]]; then
                    printf '%s' "$MOCK_GH_PR_VIEW_BODIES"
                else
                    printf 'no marker'
                fi
                ;;
            comment)
                exit 0
                ;;
            *)
                echo "{}"
                ;;
        esac
        ;;
    *)
        echo "{}"
        ;;
esac
exit 0
GH_EOF
    chmod +x "$TEMP_DIR/bin/gh"

    ln -sf "$(command -v jq)" "$TEMP_DIR/bin/jq" 2>/dev/null || true

    export HOME="$TEMP_DIR/home"
    export PATH="$TEMP_DIR/bin:$PATH"
    export REPO_DIR="$REPO_DIR"
    export SCRIPT_DIR="$SCRIPT_DIR"
    export GH_CALLS_FILE="$TEMP_DIR/gh-calls.log"
    : > "$GH_CALLS_FILE"
}

cleanup_env() {
    # Restore policy.json if it was backed up
    if [[ -n "${TEMP_DIR:-}" && -f "$TEMP_DIR/policy.json.bak" ]]; then
        cp "$TEMP_DIR/policy.json.bak" "$REPO_DIR/config/policy.json"
    fi
    if [[ -n "$TEMP_DIR" && -d "$TEMP_DIR" ]]; then
        rm -rf "$TEMP_DIR"
    fi
}
trap 'cleanup_env; sw_test_teardown' EXIT

run_test() {
    local test_name="$1"
    local test_fn="$2"
    TOTAL=$((TOTAL + 1))
    echo -ne "  ${CYAN}▸${RESET} ${test_name}... "
    local result=0
    "$test_fn" || result=$?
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
# TESTS — Behavioral CLI tests for shipwright review-rerun (bash & TS parity)
# ═══════════════════════════════════════════════════════════════════════════════

test_default_marker_in_posted_comment() {
    : > "$GH_CALLS_FILE"
    rm -f "$REPO_DIR/config/policy.json"
    MOCK_GH_PR_VIEW_BODIES='random comment' bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 aaaa1111 >/dev/null 2>&1 || return 1
    grep -q "shipwright-review-rerun" "$GH_CALLS_FILE" 2>/dev/null || return 1
}

test_custom_marker_from_policy() {
    : > "$GH_CALLS_FILE"
    mkdir -p "$REPO_DIR/config"
    echo '{"codeReviewAgent":{"rerunMarker":"<!-- custom-marker -->"}}' > "$REPO_DIR/config/policy.json"
    MOCK_GH_PR_VIEW_BODIES='random comment' bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 bbbb2222 >/dev/null 2>&1 || return 1
    grep -q "custom-marker" "$GH_CALLS_FILE" 2>/dev/null || return 1
}

test_check_reports_already_requested() {
    rm -f "$REPO_DIR/config/policy.json"
    local output
    output=$(MOCK_GH_HEAD_SHA="abc123def" MOCK_GH_PR_VIEW_BODIES='<!-- shipwright-review-rerun -->
**Review Rerun Requested**
sha:abc123def
---' bash "$SCRIPT_DIR/sw-review-rerun.sh" check 1 2>&1) || return 1
    echo "$output" | grep >/dev/null "already requested" || return 1
    echo "$output" | grep >/dev/null "head_sha=abc123def" || return 1
}

test_check_reports_not_requested() {
    rm -f "$REPO_DIR/config/policy.json"
    local output
    output=$(MOCK_GH_HEAD_SHA="abc123def" MOCK_GH_PR_VIEW_BODIES='Some other comment' bash "$SCRIPT_DIR/sw-review-rerun.sh" check 1 2>&1) || return 1
    echo "$output" | grep >/dev/null "No rerun requested" || return 1
    echo "$output" | grep >/dev/null "head_sha=abc123def" || return 1
}

test_different_shas_dedup_independently() {
    rm -f "$REPO_DIR/config/policy.json"
    local bodies='<!-- shipwright-review-rerun -->
sha:abc123
---'
    : > "$GH_CALLS_FILE"
    MOCK_GH_PR_VIEW_BODIES="$bodies" bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 abc123 >/dev/null 2>&1 || return 1
    ! grep -q "pr comment" "$GH_CALLS_FILE" 2>/dev/null || return 1

    : > "$GH_CALLS_FILE"
    MOCK_GH_PR_VIEW_BODIES="$bodies" bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 xyz789 >/dev/null 2>&1 || return 1
    grep -q "pr comment" "$GH_CALLS_FILE" 2>/dev/null || return 1
}

test_request_rerun_missing_pr_number() {
    local output
    output=$(bash "$SCRIPT_DIR/sw-review-rerun.sh" request "" "abc123" 2>&1) || true
    echo "$output" | grep >/dev/null "Usage\|pr_number\|Missing" || return 1
}

test_request_rerun_missing_sha() {
    local output
    output=$(bash "$SCRIPT_DIR/sw-review-rerun.sh" request "42" "" 2>&1) || true
    echo "$output" | grep >/dev/null "Usage\|head_sha\|Missing" || return 1
}

test_request_rerun_skips_when_already_requested() {
    : > "$GH_CALLS_FILE"
    rm -f "$REPO_DIR/config/policy.json"
    MOCK_GH_PR_VIEW_BODIES='<!-- shipwright-review-rerun -->

sha:abc12345

---' bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 abc12345 >/dev/null 2>&1 || return 1
    ! grep -q "pr comment" "$GH_CALLS_FILE" 2>/dev/null || return 1
}

test_request_rerun_posts_when_not_requested() {
    : > "$GH_CALLS_FILE"
    rm -f "$REPO_DIR/config/policy.json"
    MOCK_GH_PR_VIEW_BODIES='random comment' bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 deadbeef123 >/dev/null 2>&1 || return 1
    grep -q "pr comment" "$GH_CALLS_FILE" 2>/dev/null || return 1
}

test_request_rerun_gh_failure_graceful() {
    local output
    output=$(MOCK_GH_PR_VIEW_BODIES='other' MOCK_GH_FAIL=1 bash "$SCRIPT_DIR/sw-review-rerun.sh" request 1 failsha123 2>&1) || true
    echo "$output" | grep >/dev/null "Failed\|error\|Error" || return 1
}

test_check_rerun_state_missing_pr() {
    local output
    output=$(bash "$SCRIPT_DIR/sw-review-rerun.sh" check "" 2>&1) || true
    echo "$output" | grep >/dev/null "Could not get head SHA\|error\|Usage" || return 1
}

test_main_help() {
    local output
    output=$(bash "$SCRIPT_DIR/sw-review-rerun.sh" help 2>&1)
    echo "$output" | grep >/dev/null "request\|check\|wait" || return 1
}

test_main_unknown_subcommand() {
    local output ec=0
    output=$(bash "$SCRIPT_DIR/sw-review-rerun.sh" unknown_cmd 2>&1) || ec=$?
    [[ "$ec" -ne 0 ]] || return 1
    echo "$output" | grep >/dev/null "Unknown\|unknown" || return 1
}

# ═══════════════════════════════════════════════════════════════════════════════
# MAIN
# ═══════════════════════════════════════════════════════════════════════════════

main() {
    echo ""
    echo -e "${CYAN}${BOLD}╔═══════════════════════════════════════════════════════════╗${RESET}"
    echo -e "${CYAN}${BOLD}║  shipwright review-rerun — Test Suite (13 tests)          ║${RESET}"
    echo -e "${CYAN}${BOLD}╚═══════════════════════════════════════════════════════════╝${RESET}"
    echo ""

    echo -e "${DIM}Setting up test environment...${RESET}"
    setup_env
    echo ""

    echo -e "${PURPLE}${BOLD}Policy marker${RESET}"
    run_test "Default rerun marker used when no policy" test_default_marker_in_posted_comment
    run_test "Custom rerun marker loaded from policy.json" test_custom_marker_from_policy
    echo ""

    echo -e "${PURPLE}${BOLD}SHA deduplication & check${RESET}"
    run_test "check reports already requested when marker+sha present" test_check_reports_already_requested
    run_test "check reports not requested when no marker" test_check_reports_not_requested
    run_test "Different SHAs deduplicate independently" test_different_shas_dedup_independently
    run_test "request skips when same SHA already requested" test_request_rerun_skips_when_already_requested
    run_test "request posts when SHA not yet requested" test_request_rerun_posts_when_not_requested
    echo ""

    echo -e "${PURPLE}${BOLD}Error handling${RESET}"
    run_test "request handles missing PR number" test_request_rerun_missing_pr_number
    run_test "request handles missing SHA" test_request_rerun_missing_sha
    run_test "request handles gh failure gracefully" test_request_rerun_gh_failure_graceful
    run_test "check handles missing PR number" test_check_rerun_state_missing_pr
    echo ""

    echo -e "${PURPLE}${BOLD}Main entry${RESET}"
    run_test "main help shows subcommands" test_main_help
    run_test "main unknown subcommand errors" test_main_unknown_subcommand
    echo ""

    echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════════${RESET}"
    if [[ "$FAIL" -eq 0 ]]; then
        echo -e "${GREEN}${BOLD}  All ${TOTAL} tests passed${RESET}"
    else
        echo -e "${RED}${BOLD}  ${FAIL} of ${TOTAL} tests failed${RESET}"
        for f in "${FAILURES[@]}"; do
            echo -e "  ${RED}✗${RESET} $f"
        done
    fi
    echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════════${RESET}"
    echo ""
    exit "$FAIL"
}

main "$@"
