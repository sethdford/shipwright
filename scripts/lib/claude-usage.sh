#!/usr/bin/env bash
# Module: claude-usage
# Token and USD accounting for the claude CLI calls of the acceptance test writer.
[[ -n "${_CLAUDE_USAGE_LOADED:-}" ]] && return 0
_CLAUDE_USAGE_LOADED=1
SW_AGENT_EXEC="${SW_AGENT_EXEC:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/agent-exec.sh}"

# The claude CLI reports usage only in its JSON output (`--output-format json`): one result object,
# or an array of messages ending in one with --verbose. Text mode prints no usage on stdout or
# stderr, so a call that runs in text mode costs nothing in the ledger.

# _add_usd A B — prints A + B (decimal USD; empty or non-numeric counts as 0).
_add_usd() {
    awk -v a="${1:-0}" -v b="${2:-0}" 'BEGIN{ if (a !~ /^[0-9]*\.?[0-9]+([eE][-+]?[0-9]+)?$/) a = 0;
        if (b !~ /^[0-9]*\.?[0-9]+([eE][-+]?[0-9]+)?$/) b = 0; printf "%.6f", a + b }'
}

# parse_claude_usage FILE — adds a claude JSON result's tokens and total_cost_usd to the run totals.
# Input tokens include cache reads and writes (they are billed input). Returns 1 when FILE holds no
# JSON result, so the caller can fall back to text parsing.
parse_claude_usage() {
    local file="$1"
    [[ -s "$file" ]] || return 1
    command -v jq >/dev/null 2>&1 || return 1
    local row
    row=$(jq -r '
        (if type == "array" then (map(select(type == "object" and .type == "result")) | last)
         elif type == "object" then . else null end) as $r
        | if $r == null or ($r.usage | type) != "object" then empty else
          [ (($r.usage.input_tokens // 0) + ($r.usage.cache_read_input_tokens // 0)
             + ($r.usage.cache_creation_input_tokens // 0)),
            ($r.usage.output_tokens // 0),
            ($r.total_cost_usd // 0) ] | map(tostring) | join(" ") end' "$file" 2>/dev/null) || return 1
    [[ -n "$row" ]] || return 1
    local in_tok out_tok usd
    read -r in_tok out_tok usd <<< "$row"
    [[ "$in_tok" =~ ^[0-9]+$ ]] || in_tok=0
    [[ "$out_tok" =~ ^[0-9]+$ ]] || out_tok=0
    TOTAL_INPUT_TOKENS=$(( ${TOTAL_INPUT_TOKENS:-0} + in_tok ))
    TOTAL_OUTPUT_TOKENS=$(( ${TOTAL_OUTPUT_TOKENS:-0} + out_tok ))
    TOTAL_COST_USD=$(_add_usd "${TOTAL_COST_USD:-0}" "$usd")
    return 0
}
