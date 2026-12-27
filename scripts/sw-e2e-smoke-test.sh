#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright E2E Smoke Test — 100% Pure TypeScript CLI Verification       ║
# ║  Zero legacy bash command scripts · Zero API keys required                ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

SW="$SCRIPT_DIR/sw"

# Prints a command's output. If the command fails, shows the output on stderr, then fails the suite.
run_sw() {
    local out rc=0
    out=$("$SW" "$@" 2>&1) || rc=$?
    if [[ $rc -ne 0 ]]; then
        printf 'sw %s exited %s:\n%s\n' "$*" "$rc" "$out" >&2
        return "$rc"
    fi
    printf '%s\n' "$out"
}

print_test_section "TypeScript CLI Smoke Checks"

ver_out=$("$SW" --version 2>&1)
assert_contains "sw --version reports version" "$ver_out" "shipwright"

caps_out=$(run_sw capabilities --json)
assert_contains "sw capabilities --json returns domains" "$caps_out" '"domains"'

mcp_out=$(run_sw mcp-server --describe)
assert_contains "sw mcp-server --describe reports TAP monitor active" "$mcp_out" '"tapMonitor":true'

removed_rc=0
removed_out=$("$SW" rules evolve 2>&1) || removed_rc=$?
assert_eq "sw rules, a removed command, exits 1" "1" "$removed_rc"
assert_contains "sw rules says it was removed" "$removed_out" "was removed after v20"

cryst_out=$(run_sw optimize crystallize --demo --json)
assert_contains "sw optimize crystallize emits deterministic playbooks" "$cryst_out" '"playbooks"'

eval_rc=0
"$SW" eval audit --files "$REPO_ROOT/src/contexts/governance/domain/reference-monitor.test.ts" >/dev/null 2>&1 || eval_rc=$?
assert_eq "sw eval audit passes on sound test file" "0" "$eval_rc"

for cmd in pipeline loop daemon cost memory db checkpoint retro doctor fleet; do
    help_rc=0
    "$SW" "$cmd" --help >/dev/null 2>&1 || help_rc=$?
    assert_eq "sw $cmd --help exits 0" "0" "$help_rc"
done

print_test_section "100/100 Zero-Bash Command Retirement Verification"
for retired in sw-loop.sh sw-pipeline.sh sw-daemon.sh sw-cost.sh sw-memory.sh \
               sw-db.sh sw-tracker.sh sw-checkpoint.sh sw-discovery.sh sw-intelligence.sh; do
    assert_eq "${retired} is retired" "absent" \
        "$([[ -f "$SCRIPT_DIR/$retired" ]] && echo present || echo absent)"
done

print_test_results
