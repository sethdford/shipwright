#!/usr/bin/env bash
# Runs Shipwright on one SWE-rebench task, inside the task's container (see contestants.py).
#
# Shipwright gets what a person gets: the issue's text and the checkout. A run that does not finish
# delivers nothing: the checkout goes back to how it was, and what the run had is kept only as a log.
# With BENCH_TEMPLATE it plays that template and always hands in what it has, as plain Claude Code does;
# `ended` then says whether Shipwright vouches for it.
set -euo pipefail

goal_file="$1"
home_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
logs=/logs/agent
# Below the limit of 100 minutes that both contestants have, so that a slow run can still be recorded as stopped.
limit_s="${BENCH_LIMIT_S:-5880}"
mkdir -p "$logs"

export PATH="$home_dir/bin:$home_dir/git/bin:$PATH"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
# One model for every part of the run, whatever name a part asks for.
export ANTHROPIC_DEFAULT_OPUS_MODEL="$BENCH_MODEL"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$BENCH_MODEL"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$BENCH_MODEL"
export SW_MODELS_FILE="$home_dir/models.json"
jq --arg m "$BENCH_MODEL" '.aliases |= map_values($m)' "$home_dir/shipwright/config/models.json" >"$SW_MODELS_FILE"

# The task's image starts in its checkout.
cd "$(git rev-parse --show-toplevel)"
base="$(git rev-parse HEAD)"
git config --global --add safe.directory "$PWD"
git config --global user.name shipwright
git config --global user.email shipwright@example.com
# The images have a detached HEAD, and a pull request needs a branch to start from.
git checkout -q -B main

arm=()
if [[ -n "${BENCH_TEMPLATE:-}" ]]; then
    arm=(--pipeline "$BENCH_TEMPLATE")
    export SHIPWRIGHT_TRANSCRIPTS="$logs/transcripts"
fi
started=$SECONDS
code=0
timeout --kill-after=30 "$limit_s" "$home_dir/shipwright/scripts/sw" pipeline start \
    --goal "$(cat "$goal_file")" --local --headless --skip-gates \
    --model "$BENCH_MODEL" --fallback-model "$BENCH_MODEL" --effort "$BENCH_EFFORT" ${arm[@]+"${arm[@]}"} \
    >"$logs/pipeline.log" 2>&1 </dev/null || code=$?

ended=finished
if [[ $code -eq 124 || $code -eq 137 ]]; then
    ended=out_of_time
elif [[ $code -ne 0 ]]; then
    ended=stopped
    if grep -qE 'The model refused this account|hit your [[:alnum:]_ -]{0,30}limit' "$logs/pipeline.log"; then
        ended=account_refused
    elif grep -q '^Run outcome: blocked by the model account or the network' "$logs/pipeline.log"; then
        ended=model_unreachable
        # For whoever looks into it: does the name fail, or the way there?
        {
            cat /etc/resolv.conf
            timeout 20 getent ahostsv4 api.anthropic.com || echo "no address for the model"
            timeout 20 curl -sS -o /dev/null -w 'the model answers %{http_code}\n' https://api.anthropic.com/ || true
        } >>"$logs/pipeline.log" 2>&1
    fi
fi

# What an adversarial round found, as numbers, for the verifier.
if [[ -s .claude/pipeline-artifacts/adversarial-rounds.json ]]; then
    jq '{rounds: .rounds, found: (.tests | length)}' .claude/pipeline-artifacts/adversarial-rounds.json >"$logs/attacks.json"
fi

# Not `git add` with an exclusion: it fails when the project ignores .claude itself.
git add -A .
git reset -q -- .claude
git diff --cached --binary "$base" -- . ':(exclude).claude' >"$logs/change.patch"
git reset -q --hard "$base"
git checkout -q --detach "$base"
handed_in=false
if [[ -s "$logs/change.patch" ]] && [[ $ended == finished || -n "${BENCH_TEMPLATE:-}" ]]; then
    git apply --whitespace=nowarn "$logs/change.patch"
    handed_in=true
fi

cp -r "$HOME/.shipwright" "$logs/state" 2>/dev/null || true
# What the run's own ledger says it spent. When that cannot be read it stays unknown, never zero.
cost="$("$home_dir/shipwright/scripts/sw" cost show --json 2>/dev/null | jq '.total_cost_usd' 2>/dev/null || true)"
jq -n --arg ended "$ended" --argjson code "$code" --argjson cost "${cost:-null}" \
    --argjson seconds "$((SECONDS - started))" --argjson patch_bytes "$(wc -c <"$logs/change.patch")" --argjson handed_in "$handed_in" \
    '{ended: $ended, exit_code: $code, cost_usd: $cost, seconds: $seconds, patch_bytes: $patch_bytes, handed_in: $handed_in}' \
    >"$logs/result.json"
