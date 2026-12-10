#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  pipeline-commands test — COST_MODEL_RATES default & cost fallback       ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
setup_test_env "sw-lib-pipeline-commands-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT

print_test_header "Lib: pipeline-commands Tests"

default_rates() (
    unset COST_MODEL_RATES _MODULE_PIPELINE_COMMANDS_LOADED
    # shellcheck source=lib/pipeline-commands.sh
    source "$SCRIPT_DIR/lib/pipeline-commands.sh" >/dev/null 2>&1
    printf '%s' "$COST_MODEL_RATES"
)

print_test_section "COST_MODEL_RATES default is valid JSON (#8759)"
rates="$(default_rates)"
if printf '%s\n' "$rates" | jq -e . >/dev/null 2>&1; then
    assert_pass "COST_MODEL_RATES default parses as valid JSON"
else
    assert_fail "COST_MODEL_RATES default is not valid JSON: $rates"
fi

print_test_section "per-million rates match sw-cost.sh defaults"
assert_eq "opus input rate" "5" "$(printf '%s\n' "$rates" | jq -r --arg m opus '.[$m].input')"
assert_eq "opus output rate" "25" "$(printf '%s\n' "$rates" | jq -r --arg m opus '.[$m].output')"
assert_eq "sonnet input rate" "3" "$(printf '%s\n' "$rates" | jq -r --arg m sonnet '.[$m].input')"
assert_eq "sonnet output rate" "15" "$(printf '%s\n' "$rates" | jq -r --arg m sonnet '.[$m].output')"
assert_eq "haiku input rate" "1" "$(printf '%s\n' "$rates" | jq -r --arg m haiku '.[$m].input')"
assert_eq "haiku output rate" "5" "$(printf '%s\n' "$rates" | jq -r --arg m haiku '.[$m].output')"

cost_default_val() {
    awk -F= -v k="$1" '$1 == k { printf "%g", $2; exit }' "$SCRIPT_DIR/sw-cost.sh"
}
expected_summary="$(cost_default_val _DEFAULT_OPUS_INPUT_PER_M)/$(cost_default_val _DEFAULT_OPUS_OUTPUT_PER_M) $(cost_default_val _DEFAULT_SONNET_INPUT_PER_M)/$(cost_default_val _DEFAULT_SONNET_OUTPUT_PER_M) $(cost_default_val _DEFAULT_HAIKU_INPUT_PER_M)/$(cost_default_val _DEFAULT_HAIKU_OUTPUT_PER_M)"
actual_summary="$(printf '%s\n' "$rates" | jq -r '"\(.opus.input)/\(.opus.output) \(.sonnet.input)/\(.sonnet.output) \(.haiku.input)/\(.haiku.output)"')"
assert_eq "rates match sw-cost.sh _DEFAULT_*_PER_M" "$expected_summary" "$actual_summary"

print_test_section "_pipeline_total_cost fallback and env override"
fallback_cost() (
    unset COST_MODEL_RATES _MODULE_PIPELINE_COMMANDS_LOADED
    # shellcheck source=lib/pipeline-commands.sh
    source "$SCRIPT_DIR/lib/pipeline-commands.sh" >/dev/null 2>&1
    unset -f cost_calculate 2>/dev/null || true
    TOTAL_COST_USD=0
    TOTAL_INPUT_TOKENS=1000000
    TOTAL_OUTPUT_TOKENS=1000000
    _pipeline_total_cost "$1"
)
assert_eq "_pipeline_total_cost opus uses 5/25" "30.0000" "$(fallback_cost opus)"
assert_eq "_pipeline_total_cost haiku uses 1/5" "6.0000" "$(fallback_cost haiku)"
assert_eq "_pipeline_total_cost unknown falls back to 3/15" "18.0000" "$(fallback_cost unknown-model)"

override_rates() (
    unset _MODULE_PIPELINE_COMMANDS_LOADED
    export COST_MODEL_RATES='{"opus":{"input":9,"output":45}}'
    # shellcheck source=lib/pipeline-commands.sh
    source "$SCRIPT_DIR/lib/pipeline-commands.sh" >/dev/null 2>&1
    printf '%s' "$COST_MODEL_RATES"
)
assert_eq "caller env override is preserved" '{"opus":{"input":9,"output":45}}' "$(override_rates)"

print_test_results
