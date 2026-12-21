#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright safety-gates sites test — automated filings use intake caps  ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# Hermetic: the intake gate (_sw_ts) is a stub, gh is a mock; no tmux, no network, temp HOME.
# Each automated `gh issue create` site must go through patrol_issue_create with its own label.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REAL_SCRIPT_DIR="$SCRIPT_DIR"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Safety gates: automated issue-filing sites"

setup_test_env "safety-gates-sites"
trap 'cleanup_test_env; sw_test_teardown' EXIT

export CALLS="$TEST_TEMP_DIR/calls.log"
export TEST_TEMP_DIR
touch "$CALLS"
# gh: log every call; `issue view` answers decompose's parent lookups; `issue create` prints a URL
mock_binary "gh" 'printf "gh %s\n" "$*" >> "$CALLS"
case "${1:-} ${2:-}" in
    "issue create") echo "https://github.com/o/r/issues/77" ;;
    "issue view") case "$*" in *labels*) echo "shipwright" ;; *) echo "Parent" ;; esac ;;
esac
exit 0'

calls() { cat "$CALLS"; }
count_calls() { local n; n=$(grep -c -- "$1" "$CALLS" || true); echo "${n:-0}"; }
# The stub gate: logs its argv and returns $INTAKE_RC
INTAKE_RC=1

# run_site <function> — runs one site function in a subshell, output discarded
run_site() {
    : > "$CALLS"
    ( "$1" ) >/dev/null 2>&1 || true
}
# stub_gate — the intake gate: logs its argv and returns $INTAKE_RC (call after sourcing)
stub_gate() {
    _sw_ts() { printf "intake %s\n" "$*" >> "$CALLS"; return "$INTAKE_RC"; }
}

# ─── Structural ratchet: no bare `gh issue create` at the routed sites ───
print_test_section "routed files file issues only through patrol_issue_create"

for f in sw-patrol-meta.sh lib/pipeline-stages-monitor.sh lib/daemon-patrol.sh; do
    n=$(grep -cE '(^|[^_[:alnum:]])gh issue create' "$REAL_SCRIPT_DIR/$f" || true)
    assert_eq "${f}: no bare gh issue create" "0" "${n:-0}"
done
# Legacy bash scripts retired in Waves 5-7 (ported to TypeScript); confirm they remain absent
for retired in sw-feedback.sh sw-decompose.sh sw-decide.sh sw-strategic.sh; do
    assert_eq "${retired}: legacy bash script retired" "absent" "$([[ -f "$REAL_SCRIPT_DIR/$retired" ]] && echo present || echo absent)"
done
monitor_sites=$(grep -c 'patrol_issue_create --intake-label "incident"' "$REAL_SCRIPT_DIR/lib/pipeline-stages-monitor.sh" || true)
assert_eq "lib/pipeline-stages-monitor.sh: both incident sites use the incident label" "2" "${monitor_sites:-0}"

print_test_results
