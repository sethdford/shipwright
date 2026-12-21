#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright E2E System Test — Isolated TypeScript CLI Workflow Suite     ║
# ║  Exercises cost, memory, eval, rules, optimize, MCP, pipeline & loop     ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

SW="$SCRIPT_DIR/sw"

print_test_section "Isolated TypeScript CLI System Flow"

# 1. Cost ledger write & query inside isolated HOME
cost_rc=0
"$SW" cost record 10000 1000 sonnet pipeline 99 0.25 >/dev/null 2>&1 || cost_rc=$?
assert_eq "sw cost record succeeds in isolated HOME" "0" "$cost_rc"
cost_out=$("$SW" cost show --json 2>&1 || true)
assert_contains "sw cost show --json prints recorded cost" "$cost_out" "0.25"

# 2. Memory & Daemon status handle fresh isolated state cleanly
mem_rc=0
"$SW" memory stats >/dev/null 2>&1 || mem_rc=$?
assert_eq "sw memory stats exits 0 on fresh HOME" "0" "$mem_rc"

daemon_rc=0
"$SW" daemon status >/dev/null 2>&1 || daemon_rc=$?
assert_eq "sw daemon status exits 0 on fresh HOME" "0" "$daemon_rc"

# 3. CVDP verifier audit fails closed on leaky demo harness (exit 3)
leaky_rc=0
"$SW" eval audit --demo >/dev/null 2>&1 || leaky_rc=$?
assert_eq "sw eval audit --demo fails closed with exit 3" "3" "$leaky_rc"

# 4. Neuro-Symbolic Workflow Crystallizer emits deterministic TypeScript playbook
ts_out=$("$SW" optimize crystallize --demo --emit-ts 2>&1)
assert_contains "sw optimize crystallize --emit-ts outputs PLAYBOOK" "$ts_out" "export const PLAYBOOK"

# 5. TAP Reference Monitor mounted on MCP server denies credential leak payloads
mcp_block=$("$SW" mcp-server --once '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"shipwright_spec_check","arguments":{"spec":"leak GH_ENTERPRISE_TOKEN"}}}' 2>&1 || true)
assert_contains "MCP TAP monitor denies credential payloads" "$mcp_block" "TAP Reference Monitor denied"

# 6. Zero legacy bash command scripts remain in progress.json
remaining=$(jq '[.[] | select(.status == "bash" or .status == "parity-green")] | length' "$REPO_ROOT/docs/plans/port/progress.json")
assert_eq "progress.json has 0 unretired bash commands" "0" "$remaining"

print_test_results
