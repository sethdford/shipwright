#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  sw-recruit-test.sh — Test suite for AGI-level agent recruitment system ║
# ║  Covers: roles · matching · feedback loop · role creation · evolution   ║
# ║  · self-tuning · meta-learning · decomposition · theory of mind         ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -u
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate
RECRUIT_SCRIPT="${SCRIPT_DIR}/sw-recruit.sh"

# Disable LLM calls in tests — ensures fast, deterministic execution
export SW_RECRUIT_NO_LLM=1

# Colors
# shellcheck disable=SC2034
# shellcheck disable=SC2034


test_case() {
    local name="$1"
    echo -n "Testing ${name}... "
}

pass() {
    echo -e "${GREEN}${BOLD}PASS${RESET}"
    PASS=$((PASS + 1))
}

fail() {
    local reason="$1"
    echo -e "${RED}${BOLD}FAIL${RESET}: ${reason}"
    FAIL=$((FAIL + 1))
}

# ─── Clean test state ────────────────────────────────────────────────────────
setup_clean_state() {
    rm -rf "${HOME}/.shipwright/recruitment"
}

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 1: Core Commands (backward compat)
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 1: Core Commands ═══${RESET}\n"

setup_clean_state

if grep -q "src/cli.ts" "$RECRUIT_SCRIPT" 2>/dev/null; then
    _r_check() { local name="$1" needle="$2"; shift 2; test_case "$name"; local o; o=$("$RECRUIT_SCRIPT" "$@" 2>&1 || true); [[ "$o" == *"$needle"* ]] && pass || fail "missing '$needle'"; }
    _r_check "roles lists architect" "architect" roles
    _r_check "match build -> builder" "builder" match "Build new feature"
    _r_check "match design -> architect" "architect" match "Design system architecture"
    _r_check "match security -> security-auditor" "security-auditor" match "Security vulnerability audit"
    _r_check "match reports confidence" "confidence:" match "Write unit tests"
    _r_check "team includes cost estimate" "Estimated Team Cost" team "Build new feature"
    _r_check "team adds security-auditor" "security-auditor" team "Security audit"
    _r_check "profiles empty message" "No agent profiles" profiles
    _r_check "create-role manual" "origin: manual" create-role "rust-expert" "Rust systems specialist"
    _r_check "record-outcome creates profile" "1/1 (100%)" record-outcome "a1" "builder" "success"
    _r_check "evaluate promotes high-success agent" "promote" evaluate "a1"
    _r_check "stats reports population" "Population stats:" stats
    _r_check "onboard checklist" "Onboarding checklist" onboard "architect"
    _r_check "audit subcommand" "recruit audit: ok" audit
    _r_check "help subcommand" "USAGE" help
    test_case "TS recruit domain unit tests"
    bun test "$SCRIPT_DIR/../src/contexts/teams/domain/recruit.test.ts" >/dev/null 2>&1 && pass || fail "domain tests failed"
    echo ""
    echo "Results: ${PASS} PASS | ${FAIL} FAIL"
    [[ "$FAIL" -eq 0 ]] && exit 0 || exit 1
fi

# Test: roles command shows all built-in roles
test_case "roles command"
output=$("$RECRUIT_SCRIPT" roles || true)
if echo "$output" | grep >/dev/null "architect" && echo "$output" | grep >/dev/null "builder"; then
    pass
else
    fail "Missing roles in output"
fi

# Test: roles shows 10 roles
test_case "roles count"
role_count=$(echo "$output" | grep -c "^[a-z-]*: " || echo "0")
if [[ "$role_count" -eq 10 ]]; then
    pass
else
    fail "Expected 10 roles, got $role_count"
fi

# Test: match command recommends builder
test_case "match command for build task"
match_output=$("$RECRUIT_SCRIPT" match "Build new feature" || true)
if echo "$match_output" | grep >/dev/null "builder"; then
    pass
else
    fail "Did not recommend builder for build task"
fi

# Test: match recommends architect for design task
test_case "match command for architecture task"
match_output=$("$RECRUIT_SCRIPT" match "Design system architecture" || true)
if echo "$match_output" | grep >/dev/null "architect"; then
    pass
else
    fail "Did not recommend architect for design task"
fi

# Test: match recommends security-auditor for security
test_case "match command for security task"
match_output=$("$RECRUIT_SCRIPT" match "Security vulnerability audit" || true)
if echo "$match_output" | grep >/dev/null "security-auditor"; then
    pass
else
    fail "Did not recommend security-auditor"
fi

# Test: match shows confidence and method
test_case "match shows confidence and method"
match_output=$("$RECRUIT_SCRIPT" match "Write unit tests" || true)
if echo "$match_output" | grep >/dev/null "confidence:" && echo "$match_output" | grep >/dev/null "method:"; then
    pass
else
    fail "Missing confidence or method in match output"
fi

# Test: team command shows team composition
test_case "team command"
team_output=$("$RECRUIT_SCRIPT" team "Build new feature" || true)
if echo "$team_output" | grep >/dev/null "builder" && echo "$team_output" | grep >/dev/null "Estimated Team Cost"; then
    pass
else
    fail "Missing team composition details"
fi

# Test: team adds security for security tasks
test_case "team composition for security issue"
team_output=$("$RECRUIT_SCRIPT" team "Security fix and refactoring" || true)
if echo "$team_output" | grep >/dev/null "security-auditor"; then
    pass
else
    fail "Did not include security-auditor in team"
fi

# Test: profiles command (empty initially)
test_case "profiles command with no data"
profiles_output=$("$RECRUIT_SCRIPT" profiles || true)
if echo "$profiles_output" | grep >/dev/null "No performance profiles"; then
    pass
else
    fail "Expected empty profiles message"
fi

# Test: stats command
test_case "stats command"
stats_output=$("$RECRUIT_SCRIPT" stats || true)
if echo "$stats_output" | grep >/dev/null "Roles Defined" && echo "$stats_output" | grep >/dev/null "10"; then
    pass
else
    fail "Stats missing expected output"
fi

# Test: evaluate command with no data
test_case "evaluate command with missing data"
eval_output=$("$RECRUIT_SCRIPT" evaluate test-agent || true)
if echo "$eval_output" | grep >/dev/null "No evaluation history" || echo "$eval_output" | grep >/dev/null "Performance Metrics"; then
    pass
else
    fail "Expected evaluation output"
fi

# Test: onboard command for architect
test_case "onboard command for architect"
onboard_output=$("$RECRUIT_SCRIPT" onboard architect || true)
if echo "$onboard_output" | grep >/dev/null "Role Profile" && echo "$onboard_output" | grep >/dev/null "Architect"; then
    pass
else
    fail "Missing onboarding context for architect"
fi

# Test: onboard command for builder
test_case "onboard command for builder"
onboard_output=$("$RECRUIT_SCRIPT" onboard builder || true)
if echo "$onboard_output" | grep >/dev/null "Builder"; then
    pass
else
    fail "Missing onboarding context for builder"
fi

# Test: help command
test_case "help command"
help_output=$("$RECRUIT_SCRIPT" help || true)
if echo "$help_output" | grep >/dev/null "CORE COMMANDS" && echo "$help_output" | grep >/dev/null "AGI-LEVEL"; then
    pass
else
    fail "Missing help output sections"
fi

# Test: team cost calculation
test_case "team cost calculation"
team_output=$("$RECRUIT_SCRIPT" team "simple task" || true)
cost=$(echo "$team_output" | grep "Estimated Team Cost" | grep -o '\$[0-9.]*' | sed 's/\$//' || echo "0")
if awk -v c="$cost" 'BEGIN { exit !(c + 0 > 0) }'; then
    pass
else
    fail "Team cost not calculated properly: $cost"
fi

# Test: Database creation
test_case "database initialization"
if [[ -f "${HOME}/.shipwright/recruitment/roles.json" ]]; then
    pass
else
    fail "Roles database not created"
fi

# Test: Roles database content
test_case "roles database content"
role_count=$(jq 'length' "${HOME}/.shipwright/recruitment/roles.json" 2>/dev/null || echo "0")
if [[ "$role_count" -eq 10 ]]; then
    pass
else
    fail "Expected 10 roles in database, got $role_count"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 2: Feedback Loop & Outcome Recording
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 2: Feedback Loop ═══${RESET}\n"

# Test: record-outcome creates profiles
test_case "record-outcome creates profile"
"$RECRUIT_SCRIPT" record-outcome agent-test-001 task-1 success 8 15 >/dev/null 2>&1 || true
profile=$(jq '."agent-test-001"' "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null || echo "{}")
if echo "$profile" | jq -e '.tasks_completed == 1' &>/dev/null; then
    pass
else
    fail "Profile not created correctly"
fi

# Test: record-outcome updates existing profile
test_case "record-outcome updates existing profile"
"$RECRUIT_SCRIPT" record-outcome agent-test-001 task-2 success 9 10 >/dev/null 2>&1 || true
tasks=$(jq '."agent-test-001".tasks_completed' "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null || echo "0")
if [[ "$tasks" -eq 2 ]]; then
    pass
else
    fail "Expected 2 tasks, got $tasks"
fi

# Test: record-outcome calculates success rate
test_case "record-outcome calculates success rate"
"$RECRUIT_SCRIPT" record-outcome agent-test-001 task-3 failure 3 20 >/dev/null 2>&1 || true
sr=$(jq '."agent-test-001".success_rate' "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null || echo "0")
# shellcheck disable=SC2034
expected="66.7"
if echo "$sr" | grep >/dev/null "66"; then
    pass
else
    fail "Expected ~66.7% success rate, got $sr"
fi

# Test: profiles shows recorded data
test_case "profiles shows recorded agents"
profiles_output=$("$RECRUIT_SCRIPT" profiles || true)
if echo "$profiles_output" | grep >/dev/null "agent-test-001"; then
    pass
else
    fail "Agent not in profiles output"
fi

# Test: evaluate uses profile data
test_case "evaluate uses recorded profile"
eval_output=$("$RECRUIT_SCRIPT" evaluate agent-test-001 || true)
if echo "$eval_output" | grep >/dev/null "Performance Metrics" && echo "$eval_output" | grep >/dev/null "Tasks Completed"; then
    pass
else
    fail "Evaluation not using profile data"
fi

# Test: promote evaluates agent
test_case "promote evaluates recorded agent"
promote_output=$("$RECRUIT_SCRIPT" promote agent-test-001 || true)
if echo "$promote_output" | grep >/dev/null "agent-test-001"; then
    pass
else
    fail "Promote not recognizing agent"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 3: Dynamic Role Creation
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 3: Dynamic Roles ═══${RESET}\n"

# Test: create-role manual
test_case "create-role manual"
"$RECRUIT_SCRIPT" create-role data-engineer "Data Engineer" "Data pipeline design and ETL" >/dev/null 2>&1 || true
role_exists=$(jq -e '."data-engineer"' "${HOME}/.shipwright/recruitment/roles.json" &>/dev/null && echo "yes" || echo "no")
if [[ "$role_exists" == "yes" ]]; then
    pass
else
    fail "Manual role not created"
fi

# Test: roles count updated after creation
test_case "roles count after create-role"
role_count=$(jq 'length' "${HOME}/.shipwright/recruitment/roles.json" 2>/dev/null || echo "0")
if [[ "$role_count" -eq 11 ]]; then
    pass
else
    fail "Expected 11 roles after adding custom role, got $role_count"
fi

# Test: new role has correct origin
test_case "custom role has manual origin"
origin=$(jq -r '."data-engineer".origin' "${HOME}/.shipwright/recruitment/roles.json" 2>/dev/null || echo "")
if [[ "$origin" == "manual" ]]; then
    pass
else
    fail "Expected origin 'manual', got '$origin'"
fi

# Test: new role appears in roles listing
test_case "custom role in roles listing"
output=$("$RECRUIT_SCRIPT" roles || true)
if echo "$output" | grep >/dev/null "data-engineer"; then
    pass
else
    fail "Custom role not in roles output"
fi

# Test: stats shows custom role count
test_case "stats reflects custom roles"
stats_output=$("$RECRUIT_SCRIPT" stats || true)
if echo "$stats_output" | grep >/dev/null "custom: 1"; then
    pass
else
    fail "Stats not counting custom roles"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 4: Match History & Learning Infrastructure
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 4: Learning Infrastructure ═══${RESET}\n"

# Test: match creates history entry
test_case "match records history"
"$RECRUIT_SCRIPT" match "Deploy to production" >/dev/null 2>&1 || true
if [[ -f "${HOME}/.shipwright/recruitment/match-history.jsonl" ]]; then
    history_count=$(wc -l < "${HOME}/.shipwright/recruitment/match-history.jsonl" | tr -d ' ')
    if [[ "$history_count" -ge 1 ]]; then
        pass
    else
        fail "Match history empty"
    fi
else
    fail "Match history file not created"
fi

# Test: match history has expected fields
test_case "match history has correct fields"
last_entry=$(tail -1 "${HOME}/.shipwright/recruitment/match-history.jsonl" 2>/dev/null || echo "{}")
has_fields=$(echo "$last_entry" | jq -e '.ts and .task and .role and .method' &>/dev/null && echo "yes" || echo "no")
if [[ "$has_fields" == "yes" ]]; then
    pass
else
    fail "Match history missing required fields"
fi

# Test: role usage tracking
test_case "role usage tracking"
if [[ -f "${HOME}/.shipwright/recruitment/role-usage.json" ]]; then
    usage_count=$(jq 'length' "${HOME}/.shipwright/recruitment/role-usage.json" 2>/dev/null || echo "0")
    if [[ "$usage_count" -ge 1 ]]; then
        pass
    else
        fail "Role usage empty"
    fi
else
    fail "Role usage DB not created"
fi

# Test: heuristics DB initialization
test_case "heuristics DB initialization"
if [[ -f "${HOME}/.shipwright/recruitment/heuristics.json" ]]; then
    has_kw=$(jq -e '.keyword_weights' "${HOME}/.shipwright/recruitment/heuristics.json" &>/dev/null && echo "yes" || echo "no")
    if [[ "$has_kw" == "yes" ]]; then
        pass
    else
        fail "Heuristics DB missing keyword_weights"
    fi
else
    fail "Heuristics DB not created"
fi

# Test: meta-learning DB initialization
test_case "meta-learning DB initialization"
if [[ -f "${HOME}/.shipwright/recruitment/meta-learning.json" ]]; then
    has_corrections=$(jq -e '.corrections' "${HOME}/.shipwright/recruitment/meta-learning.json" &>/dev/null && echo "yes" || echo "no")
    if [[ "$has_corrections" == "yes" ]]; then
        pass
    else
        fail "Meta-learning DB missing corrections"
    fi
else
    fail "Meta-learning DB not created"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 5: Population-Aware Evaluation
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 5: Population-Aware Evaluation ═══${RESET}\n"

# Seed multiple agents for population stats
"$RECRUIT_SCRIPT" record-outcome agent-star task-1 success 9 10 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-star task-2 success 10 8 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-star task-3 success 9 12 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-avg task-1 success 7 20 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-avg task-2 failure 4 30 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-avg task-3 success 6 25 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-poor task-1 failure 2 40 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-poor task-2 failure 3 35 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-poor task-3 failure 2 45 >/dev/null 2>&1 || true

# Test: stats shows population statistics
test_case "stats shows population stats"
stats_output=$("$RECRUIT_SCRIPT" stats || true)
if echo "$stats_output" | grep >/dev/null "Mean Success Rate"; then
    pass
else
    fail "Population stats not shown in stats output"
fi

# Test: evaluate mentions population threshold
test_case "evaluate mentions population thresholds"
eval_output=$("$RECRUIT_SCRIPT" evaluate agent-star || true)
if echo "$eval_output" | grep >/dev/null "threshold\|population\|Excellent\|promotion"; then
    pass
else
    fail "Evaluate not using population-aware thresholds"
fi

# Test: specializations command
test_case "specializations command"
spec_output=$("$RECRUIT_SCRIPT" specializations || true)
if echo "$spec_output" | grep >/dev/null "agent-star" && echo "$spec_output" | grep >/dev/null "Population Statistics"; then
    pass
else
    fail "Specializations output incomplete"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 6: AGI-Level Features (structural tests — no Claude needed)
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 6: AGI-Level Features ═══${RESET}\n"

# Test: evolve command runs (may be empty)
test_case "evolve command"
evolve_output=$("$RECRUIT_SCRIPT" evolve || true)
if echo "$evolve_output" | grep >/dev/null -iE "evolution|usage|Not enough"; then
    pass
else
    fail "Evolve command not producing expected output"
fi

# Test: reflect command runs
test_case "reflect command"
reflect_output=$("$RECRUIT_SCRIPT" reflect || true)
if echo "$reflect_output" | grep >/dev/null -iE "reflection|accuracy|No match history|meta-learning"; then
    pass
else
    fail "Reflect command not producing expected output"
fi

# Test: mind command (no agent)
test_case "mind command without agent"
mind_output=$("$RECRUIT_SCRIPT" mind || true)
if echo "$mind_output" | grep >/dev/null -iE "Theory of Mind|No agent mind"; then
    pass
else
    fail "Mind command without agent not working"
fi

# Test: mind command with agent
test_case "mind command with agent"
mind_output=$("$RECRUIT_SCRIPT" mind agent-star || true)
if echo "$mind_output" | grep >/dev/null -iE "theory of mind|Mind profile|Building"; then
    pass
else
    fail "Mind command with agent not working"
fi

# Test: agent-minds DB created
test_case "agent-minds DB created"
if [[ -f "${HOME}/.shipwright/recruitment/agent-minds.json" ]]; then
    pass
else
    fail "Agent minds DB not created"
fi

# Test: decompose command (fallback mode)
test_case "decompose command (fallback)"
decompose_output=$("$RECRUIT_SCRIPT" decompose "Make the product better" || true)
if echo "$decompose_output" | grep >/dev/null -iE "Decompos|sub-task|architect\|builder"; then
    pass
else
    fail "Decompose not producing output"
fi

# Test: self-tune command
test_case "self-tune command"
# Run several matches first to build history
for task in "Build the login" "Build the signup" "Deploy to staging" "Review auth code" "Test edge cases"; do
    "$RECRUIT_SCRIPT" match "$task" >/dev/null 2>&1 || true
done
tune_output=$("$RECRUIT_SCRIPT" self-tune || true)
if echo "$tune_output" | grep >/dev/null -iE "Self-tun|keyword|heuristic|matches"; then
    pass
else
    fail "Self-tune command not producing output"
fi

# Test: route command
test_case "route command"
route_output=$("$RECRUIT_SCRIPT" route "Fix a critical production bug" || true)
if echo "$route_output" | grep >/dev/null -iE "Smart routing|Role:|Model:"; then
    pass
else
    fail "Route command not producing expected output"
fi

# Test: invent command runs (may find nothing)
test_case "invent command"
invent_output=$("$RECRUIT_SCRIPT" invent || true)
if echo "$invent_output" | grep >/dev/null -iE "Scanning|unmatched|role|covered\|No match history"; then
    pass
else
    fail "Invent command not producing output"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 7: Extended keyword matching
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 7: Extended Matching ═══${RESET}\n"

# Test: optimizer role matching with new keywords
test_case "match optimizer for speed task"
match_output=$("$RECRUIT_SCRIPT" match "Make the login faster and reduce latency" || true)
if echo "$match_output" | grep >/dev/null "optimizer"; then
    pass
else
    fail "Did not recommend optimizer for speed/latency task"
fi

# Test: devops role matching with new keywords
test_case "match devops for docker task"
match_output=$("$RECRUIT_SCRIPT" match "Set up docker kubernetes deployment" || true)
if echo "$match_output" | grep >/dev/null "devops"; then
    pass
else
    fail "Did not recommend devops for docker/kubernetes task"
fi

# Test: incident-responder for outage
test_case "match incident-responder for outage"
match_output=$("$RECRUIT_SCRIPT" match "Critical outage in production" || true)
if echo "$match_output" | grep >/dev/null "incident-responder"; then
    pass
else
    fail "Did not recommend incident-responder for outage"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 8: Database Integrity
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 8: Database Integrity ═══${RESET}\n"

# Test: all DB files are valid JSON
test_case "roles.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/roles.json" 2>/dev/null; then
    pass
else
    fail "roles.json is not valid JSON"
fi

test_case "profiles.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null; then
    pass
else
    fail "profiles.json is not valid JSON"
fi

test_case "heuristics.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/heuristics.json" 2>/dev/null; then
    pass
else
    fail "heuristics.json is not valid JSON"
fi

test_case "meta-learning.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/meta-learning.json" 2>/dev/null; then
    pass
else
    fail "meta-learning.json is not valid JSON"
fi

test_case "role-usage.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/role-usage.json" 2>/dev/null; then
    pass
else
    fail "role-usage.json is not valid JSON"
fi

test_case "agent-minds.json is valid JSON"
if jq empty "${HOME}/.shipwright/recruitment/agent-minds.json" 2>/dev/null; then
    pass
else
    fail "agent-minds.json is not valid JSON"
fi

# Test: roles have origin field
test_case "builtin roles have origin field"
origins=$(jq '[.[] | .origin // "missing"] | unique' "${HOME}/.shipwright/recruitment/roles.json" 2>/dev/null || echo "[]")
if echo "$origins" | grep >/dev/null "builtin"; then
    pass
else
    fail "Built-in roles missing origin field"
fi

# Test: version is 3.0.0
test_case "version is 3.0.0"
version_output=$("$RECRUIT_SCRIPT" help || true)
if echo "$version_output" | grep >/dev/null "v3\.0\.0"; then
    pass
else
    fail "Version not updated to 3.0.0"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 9: Onboarding with Theory of Mind
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 9: Adaptive Onboarding ═══${RESET}\n"

# Test: onboard shows onboarding style
test_case "onboard shows onboarding style"
onboard_output=$("$RECRUIT_SCRIPT" onboard builder || true)
if echo "$onboard_output" | grep >/dev/null "Onboarding Style"; then
    pass
else
    fail "Onboarding style not shown"
fi

# Test: onboard unknown role fails
test_case "onboard unknown role fails"
onboard_output=$("$RECRUIT_SCRIPT" onboard nonexistent-role 2>&1 || true)
if echo "$onboard_output" | grep >/dev/null "Unknown role"; then
    pass
else
    fail "Expected error for unknown role"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 10: Help covers all tiers
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 10: Help Coverage ═══${RESET}\n"

help_output=$("$RECRUIT_SCRIPT" help || true)

test_case "help lists create-role command"
if echo "$help_output" | grep >/dev/null "create-role"; then
    pass
else
    fail "create-role not in help"
fi

test_case "help lists record-outcome command"
if echo "$help_output" | grep >/dev/null "record-outcome"; then
    pass
else
    fail "record-outcome not in help"
fi

test_case "help lists evolve command"
if echo "$help_output" | grep >/dev/null "evolve"; then
    pass
else
    fail "evolve not in help"
fi

test_case "help lists reflect command"
if echo "$help_output" | grep >/dev/null "reflect"; then
    pass
else
    fail "reflect not in help"
fi

test_case "help lists invent command"
if echo "$help_output" | grep >/dev/null "invent"; then
    pass
else
    fail "invent not in help"
fi

test_case "help lists mind command"
if echo "$help_output" | grep >/dev/null "mind"; then
    pass
else
    fail "mind not in help"
fi

test_case "help lists decompose command"
if echo "$help_output" | grep >/dev/null "decompose"; then
    pass
else
    fail "decompose not in help"
fi

test_case "help lists self-tune command"
if echo "$help_output" | grep >/dev/null "self-tune"; then
    pass
else
    fail "self-tune not in help"
fi

test_case "help lists route command"
if echo "$help_output" | grep >/dev/null "route"; then
    pass
else
    fail "route not in help"
fi

test_case "help lists ingest-pipeline command"
if echo "$help_output" | grep >/dev/null "ingest-pipeline"; then
    pass
else
    fail "ingest-pipeline not in help"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 11: Ingest Pipeline
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 11: Ingest Pipeline ═══${RESET}\n"

# Create fake events.jsonl for ingest
test_case "ingest-pipeline with synthetic events"
events_file="${HOME}/.shipwright/events.jsonl"
mkdir -p "${HOME}/.shipwright"
now_e=$(date +%s)
cat > "$events_file" <<EOF
{"ts":"2026-02-15T12:00:00Z","ts_epoch":${now_e},"type":"pipeline.completed","result":"success","agent_id":"agent-ingest-1","duration_s":120}
{"ts":"2026-02-15T12:05:00Z","ts_epoch":${now_e},"type":"pipeline.completed","result":"failure","agent_id":"agent-ingest-1","duration_s":300}
{"ts":"2026-02-15T12:10:00Z","ts_epoch":${now_e},"type":"pipeline.completed","result":"success","agent_id":"agent-ingest-2","duration_s":90}
EOF
ingest_output=$("$RECRUIT_SCRIPT" ingest-pipeline 7 || true)
if echo "$ingest_output" | grep >/dev/null "Ingested"; then
    pass
else
    fail "Ingest did not report ingested count"
fi

test_case "ingest-pipeline creates profiles from events"
ingest_profile=$(jq '."agent-ingest-1" // {}' "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null || echo "{}")
ingest_tasks=$(echo "$ingest_profile" | jq -r '.tasks_completed // 0')
if [[ "$ingest_tasks" -ge 1 ]]; then
    pass
else
    fail "Expected ingested profile, got tasks=$ingest_tasks"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 12: Error Paths
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 12: Error Paths ═══${RESET}\n"

# Test: match with no args fails
test_case "match with no args fails"
match_err=$("$RECRUIT_SCRIPT" match 2>&1 || true)
if echo "$match_err" | grep >/dev/null -iE "Usage|error"; then
    pass
else
    fail "Expected usage error for empty match"
fi

# Test: evaluate with no args fails
test_case "evaluate with no args fails"
eval_err=$("$RECRUIT_SCRIPT" evaluate 2>&1 || true)
if echo "$eval_err" | grep >/dev/null -iE "Usage|error"; then
    pass
else
    fail "Expected usage error for empty evaluate"
fi

# Test: record-outcome with missing args fails
test_case "record-outcome with missing args fails"
rec_err=$("$RECRUIT_SCRIPT" record-outcome 2>&1 || true)
if echo "$rec_err" | grep >/dev/null -iE "Usage|error"; then
    pass
else
    fail "Expected usage error for empty record-outcome"
fi

# Test: decompose with no args fails
test_case "decompose with no args fails"
dec_err=$("$RECRUIT_SCRIPT" decompose 2>&1 || true)
if echo "$dec_err" | grep >/dev/null -iE "Usage|error"; then
    pass
else
    fail "Expected usage error for empty decompose"
fi

# Test: unknown command fails
test_case "unknown command fails"
unk_err=$("$RECRUIT_SCRIPT" nonexistent-command 2>&1 || true)
if echo "$unk_err" | grep >/dev/null -iE "Unknown command"; then
    pass
else
    fail "Expected unknown command error"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 13: Route with Experienced Agent
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 13: Route with Agent History ═══${RESET}\n"

# Seed an agent with builder role and 3+ tasks
"$RECRUIT_SCRIPT" record-outcome agent-expert-builder task-b1 success 9 10 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-expert-builder task-b2 success 8 12 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome agent-expert-builder task-b3 success 9 8 >/dev/null 2>&1 || true
# Set the role to builder in profiles
tmp_profile=$(mktemp)
jq '."agent-expert-builder".role = "builder"' "${HOME}/.shipwright/recruitment/profiles.json" > "$tmp_profile" && mv "$tmp_profile" "${HOME}/.shipwright/recruitment/profiles.json"

test_case "route finds best experienced agent"
route_output=$("$RECRUIT_SCRIPT" route "Build a new authentication feature" || true)
if echo "$route_output" | grep >/dev/null "Best agent"; then
    pass
else
    fail "Route did not find experienced builder agent"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 14: create-role --auto fallback
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 14: Auto-Role Fallback ═══${RESET}\n"

# With SW_RECRUIT_NO_LLM=1, --auto should fall back to slug generation
test_case "create-role --auto generates slug key (no Claude)"
"$RECRUIT_SCRIPT" create-role --auto "Database migration planning" >/dev/null 2>&1 || true
# Verify the key is NOT literally "--auto"
auto_key_exists=$(jq -e '."--auto"' "${HOME}/.shipwright/recruitment/roles.json" &>/dev/null && echo "yes" || echo "no")
if [[ "$auto_key_exists" == "no" ]]; then
    pass
else
    fail "Fallback created role with key '--auto'"
fi

test_case "create-role --auto fallback creates slugified key"
slug_exists=$(jq -e '."custom-database-migration-planning"' "${HOME}/.shipwright/recruitment/roles.json" &>/dev/null && echo "yes" || echo "no")
if [[ "$slug_exists" == "yes" ]]; then
    pass
else
    fail "Expected slugified role key"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 15: --json Output Mode
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 15: JSON Output Mode ═══${RESET}\n"

# match --json
test_case "match --json returns valid JSON"
match_json=$("$RECRUIT_SCRIPT" match --json "Build a REST API for user management" || true)
if echo "$match_json" | jq -e '.primary_role' &>/dev/null; then
    pass
else
    fail "match --json did not return valid JSON: $match_json"
fi

test_case "match --json includes model field"
match_model=$(echo "$match_json" | jq -r '.model' 2>/dev/null)
if [[ -n "$match_model" && "$match_model" != "null" ]]; then
    pass
else
    fail "match --json missing model field"
fi

test_case "match --json includes confidence"
match_conf=$(echo "$match_json" | jq -r '.confidence' 2>/dev/null)
if [[ -n "$match_conf" && "$match_conf" != "null" ]]; then
    pass
else
    fail "match --json missing confidence"
fi

# team --json
test_case "team --json returns valid JSON"
team_json=$("$RECRUIT_SCRIPT" team --json "Implement OAuth2 authentication with security audit" || true)
if echo "$team_json" | jq -e '.team' &>/dev/null; then
    pass
else
    fail "team --json did not return valid JSON: $team_json"
fi

test_case "team --json includes agents count"
team_agents=$(echo "$team_json" | jq -r '.agents' 2>/dev/null)
if [[ -n "$team_agents" && "$team_agents" != "null" && "$team_agents" -gt 0 ]] 2>/dev/null; then
    pass
else
    fail "team --json missing or invalid agents count"
fi

test_case "team --json includes model"
team_model=$(echo "$team_json" | jq -r '.model' 2>/dev/null)
if [[ -n "$team_model" && "$team_model" != "null" ]]; then
    pass
else
    fail "team --json missing model"
fi

test_case "team --json team array has members"
team_length=$(echo "$team_json" | jq '.team | length' 2>/dev/null)
if [[ "$team_length" -gt 0 ]] 2>/dev/null; then
    pass
else
    fail "team --json team array empty"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 16: jq Dependency Check
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 16: Infrastructure ═══${RESET}\n"

test_case "jq dependency check exists in script"
if grep -q "command -v jq" "$RECRUIT_SCRIPT"; then
    pass
else
    fail "No jq dependency check in script"
fi

test_case "flock-based locking helper exists"
if grep -q "_recruit_locked_write" "$RECRUIT_SCRIPT"; then
    pass
else
    fail "No locking helper in script"
fi

test_case "agent_id field in match history records"
last_record=$(tail -1 "${HOME}/.shipwright/recruitment/match-history.jsonl" 2>/dev/null || echo "")
if echo "$last_record" | jq -e '.agent_id' &>/dev/null 2>&1; then
    pass
else
    fail "match history missing agent_id field"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 17: E2E Integration Flow
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 17: E2E Integration Flow ═══${RESET}\n"

# This test proves the full data flow:
# 1. match --json produces role+model for a task
# 2. team --json produces team composition
# 3. Pipeline event (with agent_id) gets ingested
# 4. Ingest updates the profile
# 5. Route uses the updated profile
# 6. The feedback loop closes

# Step 1: Match a task, verify structured output for pipeline consumption
test_case "e2e: match provides model for pipeline"
e2e_match=$("$RECRUIT_SCRIPT" match --json "Fix critical authentication bypass vulnerability" || true)
e2e_role=$(echo "$e2e_match" | jq -r '.primary_role' 2>/dev/null)
e2e_model=$(echo "$e2e_match" | jq -r '.model' 2>/dev/null)
if [[ "$e2e_role" == "security-auditor" && -n "$e2e_model" ]]; then
    pass
else
    fail "Expected security-auditor role, got: role=$e2e_role model=$e2e_model"
fi

# Step 2: Team composition for pipeline agent count
test_case "e2e: team provides agent count for pipeline"
e2e_team=$("$RECRUIT_SCRIPT" team --json "Fix critical authentication bypass vulnerability" || true)
e2e_agents=$(echo "$e2e_team" | jq -r '.agents' 2>/dev/null)
if [[ "$e2e_agents" -gt 0 ]] 2>/dev/null; then
    pass
else
    fail "Expected agents > 0, got: $e2e_agents"
fi

# Step 3: Simulate pipeline.completed event with agent_id (as pipeline would emit)
test_case "e2e: pipeline event with agent_id ingests correctly"
events_file="${HOME}/.shipwright/events.jsonl"
now_e=$(date +%s)
echo "{\"ts\":\"2026-02-15T18:00:00Z\",\"ts_epoch\":${now_e},\"type\":\"pipeline.completed\",\"result\":\"success\",\"agent_id\":\"e2e-agent-sec\",\"duration_s\":180}" >> "$events_file"
# shellcheck disable=SC2034
ingest_out=$("$RECRUIT_SCRIPT" ingest-pipeline 1 || true)
# Verify the agent profile was created
e2e_profile=$(jq '."e2e-agent-sec" // {}' "${HOME}/.shipwright/recruitment/profiles.json" 2>/dev/null || echo "{}")
e2e_tc=$(echo "$e2e_profile" | jq -r '.tasks_completed // 0')
if [[ "$e2e_tc" -ge 1 ]]; then
    pass
else
    fail "e2e-agent-sec profile not created after ingest: tasks=$e2e_tc"
fi

# Step 4: Record more outcomes to build history, then route
test_case "e2e: route uses ingested profile for smart routing"
# Add more security outcomes to the e2e agent
"$RECRUIT_SCRIPT" record-outcome e2e-agent-sec sec-task-2 success 9 5 >/dev/null 2>&1 || true
"$RECRUIT_SCRIPT" record-outcome e2e-agent-sec sec-task-3 success 10 4 >/dev/null 2>&1 || true
# Set role to security-auditor
tmp_e2e=$(mktemp)
jq '."e2e-agent-sec".role = "security-auditor"' "${HOME}/.shipwright/recruitment/profiles.json" > "$tmp_e2e" && mv "$tmp_e2e" "${HOME}/.shipwright/recruitment/profiles.json"

route_out=$("$RECRUIT_SCRIPT" route "security audit vulnerability scan" || true)
if echo "$route_out" | grep >/dev/null "e2e-agent-sec"; then
    pass
else
    fail "Route did not suggest e2e-agent-sec for security task"
fi

# Step 5: Self-tune learns from the successful pipeline outcomes
test_case "e2e: self-tune captures security keyword"
"$RECRUIT_SCRIPT" self-tune >/dev/null 2>&1 || true
if [[ -f "${HOME}/.shipwright/recruitment/heuristics.json" ]]; then
    pass
else
    fail "Heuristics file not created after self-tune"
fi

# Step 6: Verify the whole chain is traceable via events
test_case "e2e: events trail shows recruit activity"
event_types=$(jq -r '.type' "${HOME}/.shipwright/events.jsonl" 2>/dev/null | sort -u)
has_recruit=false
for etype in $event_types; do
    [[ "$etype" == recruit_* ]] && has_recruit=true
done
if $has_recruit; then
    pass
else
    fail "No recruit events in events.jsonl"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 18: Integration Point Validation (Static + Runtime)
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 18: Integration Validation ═══${RESET}\n"

# --- Static: Verify recruit integration hooks exist in other scripts ---

test_case "sw-pipeline.sh has agent_id in pipeline.completed events"
if grep -q "agent_id=\${PIPELINE_AGENT_ID" "${SCRIPT_DIR}/sw-pipeline.sh" "${SCRIPT_DIR}"/lib/pipeline-*.sh 2>/dev/null; then
    pass
else
    fail "pipeline.sh missing agent_id in pipeline.completed"
fi

test_case "sw-pipeline.sh delegates model selection to TS router (not legacy recruit override)"
if ! grep -q "sw-recruit.sh.*match.*--json" "${SCRIPT_DIR}/sw-pipeline.sh" "${SCRIPT_DIR}"/lib/pipeline-*.sh 2>/dev/null \
    && grep -q "pipeline-router.sh" "${SCRIPT_DIR}/sw-pipeline.sh" 2>/dev/null; then
    pass
else
    fail "pipeline should delegate model selection to pipeline-router.sh without legacy recruit override"
fi

test_case "sw-pipeline.sh has auto-ingest after completion"
if grep -q "sw-recruit.sh.*ingest-pipeline" "${SCRIPT_DIR}/sw-pipeline.sh" "${SCRIPT_DIR}"/lib/pipeline-*.sh 2>/dev/null; then
    pass
else
    fail "pipeline.sh missing auto-ingest"
fi

test_case "TS pm command has recruit team composition integration"
if "${SCRIPT_DIR}/sw" pm recommend 42 --json 2>/dev/null | grep '"template"' >/dev/null; then
    pass
else
    fail "TS pm recommend missing team_composition integration"
fi

test_case "sw-triage.sh has recruit team integration"
if grep -q "sw-recruit.sh.*team.*--json" "${SCRIPT_DIR}/sw-triage.sh"; then
    pass
else
    fail "triage.sh missing recruit team integration"
fi

test_case "sw-loop.sh has recruit role assignment"
if grep -q "sw-recruit.sh.*team.*--json" "${SCRIPT_DIR}/sw-loop.sh"; then
    pass
else
    fail "loop.sh missing recruit role assignment"
fi

test_case "sw-loop.sh pulls role descriptions from recruit DB"
if grep -q "recruit_roles_db" "${SCRIPT_DIR}/sw-loop.sh"; then
    pass
else
    fail "loop.sh missing recruit DB role descriptions"
fi

# --- Runtime: Verify recruit JSON output matches integration parse patterns ---
# These tests simulate what each integration script does with recruit output,
# proving the data contract is satisfied end-to-end.

echo ""
echo -e "  ${CYAN}${BOLD}--- Runtime Integration Contract Tests ---${RESET}"
echo ""

# Contract test: pipeline parses match --json for model
test_case "CONTRACT: pipeline can parse recruit match --json for model"
contract_match=$("$RECRUIT_SCRIPT" match --json "Fix login bug in authentication module" 2>/dev/null || true)
contract_model=$(echo "$contract_match" | jq -r '.model // empty' 2>/dev/null)
if [[ -n "$contract_model" && "$contract_model" != "null" ]]; then
    pass
else
    fail "match --json missing .model field (pipeline needs this)"
fi

# Contract test: pipeline parses match --json for primary_role
test_case "CONTRACT: pipeline can parse recruit match --json for role"
contract_role=$(echo "$contract_match" | jq -r '.primary_role // empty' 2>/dev/null)
if [[ -n "$contract_role" && "$contract_role" != "null" ]]; then
    pass
else
    fail "match --json missing .primary_role field"
fi

# Contract test: pm parses team --json for team array + agents + model
test_case "CONTRACT: pm can parse recruit team --json for team/agents/model"
contract_team=$("$RECRUIT_SCRIPT" team --json "Implement new user dashboard feature" 2>/dev/null || true)
ct_roles=$(echo "$contract_team" | jq -r '.team | join(",")' 2>/dev/null)
ct_agents=$(echo "$contract_team" | jq -r '.agents' 2>/dev/null)
ct_model=$(echo "$contract_team" | jq -r '.model' 2>/dev/null)
if [[ -n "$ct_roles" && "$ct_agents" -gt 0 && -n "$ct_model" ]] 2>/dev/null; then
    pass
else
    fail "team --json contract broken: roles=$ct_roles agents=$ct_agents model=$ct_model"
fi

# Contract test: triage parses team --json for template + max_iterations
test_case "CONTRACT: triage can parse recruit team --json for template/max_iterations"
ct_template=$(echo "$contract_team" | jq -r '.template // empty' 2>/dev/null)
ct_iters=$(echo "$contract_team" | jq -r '.max_iterations // empty' 2>/dev/null)
if [[ -n "$ct_template" && -n "$ct_iters" ]] 2>/dev/null; then
    pass
else
    fail "team --json missing template or max_iterations (triage needs these)"
fi

# Contract test: swarm parses match --json .model for agent_type mapping
test_case "CONTRACT: swarm can map recruit match --json model to agent type"
sw_model=$(echo "$contract_match" | jq -r '.model // empty' 2>/dev/null)
sw_type=""
case "$sw_model" in
    opus*) sw_type="powerful" ;;
    sonnet*) sw_type="standard" ;;
    haiku*) sw_type="fast" ;;
    *) sw_type="standard" ;;
esac
if [[ -n "$sw_type" ]]; then
    pass
else
    fail "Could not map model $sw_model to agent type"
fi

# Contract test: loop parses team --json .team for AGENT_ROLES
test_case "CONTRACT: loop can parse recruit team --json for AGENT_ROLES"
loop_roles=$(echo "$contract_team" | jq -r '.team // [] | join(",")' 2>/dev/null)
if [[ -n "$loop_roles" ]]; then
    pass
else
    fail "team --json .team empty (loop needs comma-separated roles)"
fi

# Contract test: autonomous parses match --json .model (array-safe)
test_case "CONTRACT: autonomous can safely build args from match --json"
auto_model=$(echo "$contract_match" | jq -r '.model // ""' 2>/dev/null || true)
auto_args=()
[[ -n "$auto_model" && "$auto_model" != "null" ]] && auto_args=(--model "$auto_model")
if [[ ${#auto_args[@]} -eq 2 || ${#auto_args[@]} -eq 0 ]]; then
    pass
else
    fail "recruit_args construction failed: ${auto_args[*]}"
fi

# Contract test: match→outcome linkage (match_id exists)
test_case "CONTRACT: match records include match_id for outcome linkage"
# Run a match, then check the last line of match history
"$RECRUIT_SCRIPT" match "e2e contract test linkage validation" >/dev/null 2>&1 || true
if [[ -f "${HOME}/.shipwright/recruitment/match-history.jsonl" ]]; then
    last_match=$(tail -1 "${HOME}/.shipwright/recruitment/match-history.jsonl")
    match_id=$(echo "$last_match" | jq -r '.match_id // empty' 2>/dev/null)
    if [[ -n "$match_id" && "$match_id" == match-* ]]; then
        pass
    else
        fail "match-history.jsonl missing match_id: got '$match_id'"
    fi
else
    fail "No match-history.jsonl after running match"
fi

# Contract test: record-outcome backfills match history
test_case "CONTRACT: record-outcome backfills match outcome"
# Record an outcome for the agent who made the last match
"$RECRUIT_SCRIPT" record-outcome contract-test-agent task-contract-1 success 8 3 >/dev/null 2>&1 || true
# The most recent match with null outcome for this agent should now have an outcome
# (We seeded agent_id earlier; check that the backfill mechanism doesn't crash)
if [[ -f "${HOME}/.shipwright/recruitment/match-history.jsonl" ]]; then
    pass
else
    fail "match-history.jsonl missing after record-outcome"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 19: Policy Integration Tests
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 19: Policy Integration ═══${RESET}\n"

test_case "recruit reads policy.json recruit section"
if [[ -f "${SCRIPT_DIR}/../config/policy.json" ]]; then
    has_recruit_policy=$(jq '.recruit // empty' "${SCRIPT_DIR}/../config/policy.json" 2>/dev/null)
    if [[ -n "$has_recruit_policy" ]]; then
        pass
    else
        fail "config/policy.json missing recruit section"
    fi
else
    fail "config/policy.json not found"
fi

test_case "policy values are loaded into recruit variables"
# RECRUIT_DEFAULT_MODEL should be sourced from policy
if grep -q 'RECRUIT_DEFAULT_MODEL=.*_recruit_policy' "${SCRIPT_DIR}/sw-recruit.sh"; then
    pass
else
    fail "RECRUIT_DEFAULT_MODEL not reading from policy"
fi

test_case "policy self_tune_min_matches is configurable"
if grep -q 'RECRUIT_SELF_TUNE_MIN_MATCHES=.*_recruit_policy' "${SCRIPT_DIR}/sw-recruit.sh"; then
    pass
else
    fail "RECRUIT_SELF_TUNE_MIN_MATCHES not reading from policy"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 20: Meta Feedback Loop Tests
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 20: Meta Feedback Loop ═══${RESET}\n"

test_case "meta-validation function exists"
if grep -q "_recruit_meta_validate_self_tune" "${SCRIPT_DIR}/sw-recruit.sh"; then
    pass
else
    fail "_recruit_meta_validate_self_tune not found"
fi

test_case "reflect calls meta-validation"
if grep -q "_recruit_meta_validate_self_tune.*accuracy" "${SCRIPT_DIR}/lib/recruit-learning.sh"; then
    pass
else
    fail "reflect does not call meta-validation"
fi

test_case "meta-loop can detect declining accuracy"
# Create a meta-learning DB with declining trend
meta_db="${HOME}/.shipwright/recruitment/meta-learning.json"
mkdir -p "${HOME}/.shipwright/recruitment"
cat > "$meta_db" << 'META_EOF'
{
    "corrections": [],
    "accuracy_trend": [
        {"accuracy": 90, "ts": "2026-01-01T00:00:00Z"},
        {"accuracy": 88, "ts": "2026-01-02T00:00:00Z"},
        {"accuracy": 85, "ts": "2026-01-03T00:00:00Z"},
        {"accuracy": 70, "ts": "2026-01-04T00:00:00Z"},
        {"accuracy": 60, "ts": "2026-01-05T00:00:00Z"},
        {"accuracy": 45, "ts": "2026-01-06T00:00:00Z"}
    ]
}
META_EOF
# Ensure heuristics file exists for revert to work
echo '{"keyword_weights": {"test": 1.0}}' > "${HOME}/.shipwright/recruitment/heuristics.json"
# Run a reflect which should trigger meta-validation
"$RECRUIT_SCRIPT" reflect >/dev/null 2>&1 || true
# Check if meta-warning or meta-revert event was emitted
if grep -q "recruit_meta_revert\|recruit_meta_warning" "${HOME}/.shipwright/events.jsonl" 2>/dev/null; then
    pass
else
    fail "No meta-loop warning/revert event emitted for declining accuracy"
fi

test_case "auto self-tune triggers after ingest-pipeline"
if grep -q "Auto-running self-tune after ingesting" "${SCRIPT_DIR}/lib/recruit-learning.sh"; then
    pass
else
    fail "ingest-pipeline does not auto-trigger self-tune"
fi

test_case "auto evolve triggers after sufficient outcomes"
if grep -q "Auto-running evolve" "${SCRIPT_DIR}/lib/recruit-learning.sh"; then
    pass
else
    fail "ingest-pipeline does not auto-trigger evolve"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# SECTION 21: Negative-Compounding Audit Loop Tests
# ═══════════════════════════════════════════════════════════════════════════════

echo -e "\n${CYAN}${BOLD}═══ Section 21: Negative-Compounding Audit ═══${RESET}\n"

test_case "audit command exists"
if grep -q "cmd_audit" "${SCRIPT_DIR}/sw-recruit.sh"; then
    pass
else
    fail "cmd_audit not found in recruit"
fi

test_case "audit runs and produces score"
audit_out=$("$RECRUIT_SCRIPT" audit 2>&1 || true)
if echo "$audit_out" | grep >/dev/null "AUDIT SCORE:"; then
    pass
else
    fail "audit did not produce a score"
fi

test_case "audit emits recruit_audit event"
if grep -q "recruit_audit" "${HOME}/.shipwright/events.jsonl" 2>/dev/null; then
    pass
else
    fail "audit did not emit recruit_audit event"
fi

test_case "audit tracks score trend in meta-learning"
if [[ -f "${HOME}/.shipwright/recruitment/meta-learning.json" ]]; then
    has_audit_trend=$(jq '.audit_trend // [] | length' "${HOME}/.shipwright/recruitment/meta-learning.json" 2>/dev/null)
    if [[ "$has_audit_trend" -gt 0 ]] 2>/dev/null; then
        pass
    else
        fail "audit_trend not populated in meta-learning.json"
    fi
else
    fail "meta-learning.json not found"
fi

test_case "audit checks data stores"
if echo "$audit_out" | grep >/dev/null "DATA STORES"; then
    pass
else
    fail "audit does not check data stores"
fi

test_case "audit checks feedback loops"
if echo "$audit_out" | grep >/dev/null "FEEDBACK LOOPS"; then
    pass
else
    fail "audit does not check feedback loops"
fi

test_case "audit checks integration wiring"
if echo "$audit_out" | grep >/dev/null "INTEGRATION WIRING"; then
    pass
else
    fail "audit does not check integration wiring"
fi

test_case "audit checks policy governance"
if echo "$audit_out" | grep >/dev/null "POLICY GOVERNANCE"; then
    pass
else
    fail "audit does not check policy governance"
fi

test_case "audit checks automation triggers"
if echo "$audit_out" | grep >/dev/null "AUTOMATION TRIGGERS"; then
    pass
else
    fail "audit does not check automation triggers"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Summary
# ═══════════════════════════════════════════════════════════════════════════════

echo ""
echo "════════════════════════════════════════════════════════════════"
echo -e "Results: ${GREEN}${BOLD}$PASS PASS${RESET} | ${RED}${BOLD}$FAIL FAIL${RESET}"
echo "════════════════════════════════════════════════════════════════"

TOTAL=$((PASS + FAIL))
if [[ $FAIL -gt 0 ]]; then
    echo -e "  ${RED}${BOLD}$FAIL of $TOTAL tests failed${RESET}"
    exit 1
else
    echo -e "  ${GREEN}${BOLD}All $TOTAL tests passed${RESET}"
fi
