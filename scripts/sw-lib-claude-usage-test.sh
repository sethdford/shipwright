#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  claude usage test — pipeline runs record real tokens and USD            ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Regression suite for the cost ledger that logged $0 / 0 tokens for every run:
#   - stages ran claude in text mode, which reports no usage anywhere;
#   - the loop parsed only the --verbose array, not the single result object `-p --output-format json` prints;
#   - the build loop's USD replaced, instead of adding to, the other stages' spend;
#   - cost_record ignored the reported USD and had no PR to join spend to.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
setup_test_env "sw-claude-usage-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT

print_test_header "claude usage → cost ledger"

# The shape `claude -p --output-format json` prints (one object).
RESULT_OBJECT='{"type":"result","subtype":"success","is_error":false,"result":"PLAN TEXT","total_cost_usd":0.4321,"usage":{"input_tokens":1200,"cache_read_input_tokens":30000,"cache_creation_input_tokens":800,"output_tokens":2500}}'
# The --verbose shape: an array whose last "result" element holds the totals.
RESULT_ARRAY='[{"type":"system","subtype":"init"},{"type":"assistant","message":{"usage":{"input_tokens":5,"output_tokens":5}}},{"type":"result","result":"ARRAY TEXT","total_cost_usd":0.1,"usage":{"input_tokens":100,"output_tokens":50}}]'

# shellcheck source=lib/claude-usage.sh
source "$SCRIPT_DIR/lib/claude-usage.sh"
W="$TEST_TEMP_DIR/work"
mkdir -p "$W"

print_test_section "parse_claude_usage"

TOTAL_INPUT_TOKENS=0; TOTAL_OUTPUT_TOKENS=0; TOTAL_COST_USD=0
printf '%s' "$RESULT_OBJECT" > "$W/object.json"
parse_claude_usage "$W/object.json"
assert_eq "input tokens include cache reads and writes" "32000" "$TOTAL_INPUT_TOKENS"
assert_eq "output tokens counted" "2500" "$TOTAL_OUTPUT_TOKENS"
assert_eq "reported USD counted" "0.432100" "$TOTAL_COST_USD"
printf '%s' "$RESULT_ARRAY" > "$W/array.json"
parse_claude_usage "$W/array.json"
assert_eq "verbose array: input tokens add up" "32100" "$TOTAL_INPUT_TOKENS"
assert_eq "verbose array: USD adds up across calls" "0.532100" "$TOTAL_COST_USD"

printf '%s' "no usage here" > "$W/text.log"
rc=0; parse_claude_usage "$W/text.log" || rc=$?
assert_eq "a text log is not usage (caller falls back)" "1" "$rc"
printf '%s' '{"type":"result","is_error":true,"subtype":"error_max_turns","total_cost_usd":0.25,"usage":{"input_tokens":10,"output_tokens":20}}' > "$W/maxturns.json"
parse_claude_usage "$W/maxturns.json"
assert_eq "a failed turn still costs money" "0.782100" "$TOTAL_COST_USD"

print_test_section "cost_record (sw cost)"

"$SCRIPT_DIR/sw" cost record 32000 2500 opus pipeline 42 1.2345 8736 run-77 acme/widgets >/dev/null 2>&1
summary=$("$SCRIPT_DIR/sw" cost show --json)
assert_json_key "reported USD is recorded, not re-estimated" "$summary" ".total_cost_usd" "1.2345"
assert_json_key "tokens recorded (input)" "$summary" ".total_input_tokens" "32000"
assert_json_key "tokens recorded (output)" "$summary" ".total_output_tokens" "2500"
assert_json_key "issue recorded" "$summary" '.by_issue[0].issue' "42"
assert_json_key "one entry recorded" "$summary" ".entries" "1"

"$SCRIPT_DIR/sw" cost record 1000000 0 sonnet pipeline 43 >/dev/null 2>&1
summary=$("$SCRIPT_DIR/sw" cost show --json)
assert_json_key "without a reported USD the sonnet rate (3 USD/M) is estimated" "$summary" ".by_model.sonnet" "3"
assert_json_key "two entries recorded" "$summary" ".entries" "2"

"$SCRIPT_DIR/sw" cost record "" "n/a" sonnet pipeline 44 0 >/dev/null 2>&1 || true
summary=$("$SCRIPT_DIR/sw" cost show --json)
assert_json_key "non-numeric tokens are rejected and write no entry" "$summary" ".entries" "2"

echo ""
print_test_results
