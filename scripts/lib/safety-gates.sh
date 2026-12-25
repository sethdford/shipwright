# shellcheck shell=bash
# safety-gates.sh — which issues the CI workflows may dispatch (ADR-0007). Anything unclear holds an issue back.
[[ -n "${_SAFETY_GATES_LOADED:-}" ]] && return 0
_SAFETY_GATES_LOADED=1

# _sw_lower <text> — lowercase (bash 3.2 has no ${var,,}).
_sw_lower() {
    printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# The labels that hold an issue back from CI dispatch (ADR-0007, #8802).
# Auto-filed issues (label $PATROL_LABEL, default auto-patrol), stuck/failed/infra issues, and
# claimed:* issues are held until a human clears them. Labels match ignoring case.
DISPATCH_HOLD_LABELS=("shipwright-stuck" "shipwright-failed" "shipwright-infra-issue")

# dispatch_hold_labels — prints every exact hold label (lowercased), one per line.
dispatch_hold_labels() {
    printf '%s\n' "$(_sw_lower "${PATROL_LABEL:-auto-patrol}")"
    local lbl
    for lbl in "${DISPATCH_HOLD_LABELS[@]}"; do
        printf '%s\n' "$(_sw_lower "$lbl")"
    done
}

# dispatchable_issue_numbers — reads `gh issue list --json number,labels` on stdin and prints the
# numbers of the issues the CI workflows may dispatch, one per line: not carrying any label in
# dispatch_hold_labels, and not claimed by a daemon (a claimed:<machine> label).
# Anything but an array of issues exits non-zero.
dispatchable_issue_numbers() {
    local held_json
    held_json=$(dispatch_hold_labels | jq -R . | jq -s .) || return 1
    jq -r --argjson held "$held_json" '
        if type == "array" then .[] else error("issue list is not an array") end
        | select(any(.labels[].name | ascii_downcase; IN($held[]) or startswith("claimed:")) | not)
        | .number'
}
