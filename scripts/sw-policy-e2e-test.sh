#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright policy e2e test — Verify config/policy.json is honored     ║
# ║  Pipeline thresholds · Daemon defaults · Schema          ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate



assert_eq() {
    local label="$1" expected="$2" actual="$3"
    TOTAL=$((TOTAL + 1))
    if [[ "$expected" == "$actual" ]]; then
        PASS=$((PASS + 1))
        echo -e "  ${GREEN}${BOLD}✓${RESET} $label"
    else
        FAIL=$((FAIL + 1))
        FAILURES+=("$label")
        echo -e "  ${RED}${BOLD}✗${RESET} $label"
        echo -e "    ${DIM}expected: $expected${RESET}"
        echo -e "    ${DIM}actual:   $actual${RESET}"
    fi
}

assert_contains() {
    local label="$1" needle="$2" haystack="$3"
    TOTAL=$((TOTAL + 1))
    if echo "$haystack" | grep >/dev/null "$needle"; then
        PASS=$((PASS + 1))
        echo -e "  ${GREEN}${BOLD}✓${RESET} $label"
    else
        FAIL=$((FAIL + 1))
        FAILURES+=("$label")
        echo -e "  ${RED}${BOLD}✗${RESET} $label"
        echo -e "    ${DIM}output missing: $needle${RESET}"
    fi
}

assert_ge() {
    local label="$1" min="$2" actual="$3"
    TOTAL=$((TOTAL + 1))
    if [[ "$actual" -ge "$min" ]]; then
        PASS=$((PASS + 1))
        echo -e "  ${GREEN}${BOLD}✓${RESET} $label"
    else
        FAIL=$((FAIL + 1))
        FAILURES+=("$label")
        echo -e "  ${RED}${BOLD}✗${RESET} $label"
        echo -e "    ${DIM}expected >= $min, got $actual${RESET}"
    fi
}

echo ""
echo -e "  ${CYAN}${BOLD}shipwright policy e2e test${RESET}"
echo -e "  ${DIM}══════════════════════════════════════════${RESET}"

# ═══════════════════════════════════════════════════════════════════════
# Test 1: policy.json is valid JSON
# ═══════════════════════════════════════════════════════════════════════
echo ""
echo -e "  ${BOLD}Policy File Validity${RESET}"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
if [[ -f "$REPO_DIR/config/policy.json" ]]; then
    if jq empty "$REPO_DIR/config/policy.json" 2>/dev/null; then
        assert_eq "policy.json is valid JSON" "0" "0"
    else
        assert_eq "policy.json is valid JSON" "valid" "invalid"
    fi
else
    assert_eq "policy.json exists" "exists" "missing"
fi

# Test: all required top-level keys present
for key in daemon pipeline quality strategic sweep hygiene recruit; do
    val=$(jq -r ".$key // \"missing\"" "$REPO_DIR/config/policy.json" 2>/dev/null)
    if [[ "$val" != "missing" && "$val" != "null" ]]; then
        assert_eq "policy has .$key section" "present" "present"
    else
        assert_eq "policy has .$key section" "present" "missing"
    fi
done

# ═══════════════════════════════════════════════════════════════════════
# Test 2: real policy.json values match expectations
# ═══════════════════════════════════════════════════════════════════════
echo ""
echo -e "  ${BOLD}Real Policy Values Sanity${RESET}"

# Verify real config/policy.json has sane values
real_poll=$(jq -r '.daemon.poll_interval_seconds' "$REPO_DIR/config/policy.json")
assert_ge "daemon.poll_interval_seconds >= 10" "10" "$real_poll"

real_cov=$(jq -r '.pipeline.coverage_threshold_percent' "$REPO_DIR/config/policy.json")
assert_ge "pipeline.coverage_threshold >= 1" "1" "$real_cov"

real_gate=$(jq -r '.pipeline.quality_gate_score_threshold' "$REPO_DIR/config/policy.json")
assert_ge "pipeline.quality_gate_score >= 1" "1" "$real_gate"

real_max_iter=$(jq -r '.pipeline.max_iterations_default' "$REPO_DIR/config/policy.json")
assert_ge "pipeline.max_iterations_default >= 1" "1" "$real_max_iter"

real_strat=$(jq -r '.strategic.max_issues_per_cycle' "$REPO_DIR/config/policy.json")
assert_ge "strategic.max_issues_per_cycle >= 1" "1" "$real_strat"

# ═══════════════════════════════════════════════════════════════════════
# Summary
# ═══════════════════════════════════════════════════════════════════════
echo ""
echo -e "  ${DIM}──────────────────────────────────────────${RESET}"
echo ""
if [[ $FAIL -gt 0 ]]; then
    echo -e "  ${RED}${BOLD}${FAIL} of ${TOTAL} tests failed${RESET}"
    for f in "${FAILURES[@]}"; do
        echo -e "  ${RED}✗${RESET} $f"
    done
    exit 1
else
    echo -e "  ${GREEN}${BOLD}All ${TOTAL} tests passed${RESET}"
fi
