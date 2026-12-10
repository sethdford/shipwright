#!/usr/bin/env bash
# CI: snapshot the agent permission policy to RUNNER_TEMP before any agent runs (#8614 review).
#
# The copy comes from the default branch (origin/main), not the checkout, so a pull request cannot widen
# the policy its own agent runs under. The copy is read-only and lives outside the agent's working tree,
# and SW_AGENT_POLICY points agent-exec at it (agent-exec refuses a policy inside the tree in CI).
#
# Fallback: until config/agent-permissions.json is on the default branch, the checkout's copy is used, with a
# warning. After the policy merges to main this fallback is never taken.
set -euo pipefail

: "${RUNNER_TEMP:?RUNNER_TEMP must be set (GitHub Actions)}"
: "${GITHUB_ENV:?GITHUB_ENV must be set (GitHub Actions)}"
dest="$RUNNER_TEMP/agent-permissions.json"

default_branch="${SW_DEFAULT_BRANCH:-}"
if [[ -z "$default_branch" && -n "${GITHUB_REPOSITORY:-}" ]] && command -v gh >/dev/null 2>&1; then
    default_branch="$(gh api "repos/${GITHUB_REPOSITORY}" --jq '.default_branch' 2>/dev/null || true)"
fi
if [[ -z "$default_branch" ]]; then
    origin_head="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    default_branch="${origin_head#origin/}"
fi
default_branch="${default_branch:-main}"
git check-ref-format --branch "$default_branch" >/dev/null || { echo "::error::invalid default branch: $default_branch"; exit 1; }

# --depth=1 only where the checkout is already shallow (the triage job). On the pipeline job's full clone it
# would write .git/shallow and graft the fetched default-branch tip as a root commit: once it has moved since
# dispatch, origin/<default> then shares no history with HEAD, and the pr stage's rebase replays every commit.
if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
    git fetch --no-tags --depth=1 origin "$default_branch"
else
    git fetch --no-tags origin "$default_branch"
fi
if git cat-file -e "FETCH_HEAD:config/agent-permissions.json" 2>/dev/null; then
    git show "FETCH_HEAD:config/agent-permissions.json" > "$dest"
    echo "agent policy: snapshot from origin/${default_branch}"
else
    echo "::warning::config/agent-permissions.json is not on origin/${default_branch} yet; snapshotting the checkout's copy"
    cp config/agent-permissions.json "$dest"
fi
# The runner-temp deny rules are written for GitHub-hosted runners (//home/runner/work/_temp/**). Point them at
# this runner's RUNNER_TEMP, so the rule covers the directory the agent can actually reach (#8673). A runner
# whose temp directory is the hosted path is unchanged.
# The resolved path (no trailing slash, symlinks followed), so the rule matches the path the agent's tools see.
runner_temp_abs="$(cd "$RUNNER_TEMP" && pwd -P)"
jq --arg t "${runner_temp_abs#/}" \
    '.permissions.deny |= map(sub("//home/runner/work/_temp/"; "//" + $t + "/"))' "$dest" > "$dest.tmp"
mv "$dest.tmp" "$dest"
chmod 0444 "$dest"
# The model table (W2-07) is snapshotted the same way: a builder cannot change the models a later review stage uses.
mdest="$RUNNER_TEMP/models.json"
if git cat-file -e "FETCH_HEAD:config/models.json" 2>/dev/null; then
    git show "FETCH_HEAD:config/models.json" > "$mdest"
else
    echo "::warning::config/models.json is not on origin/${default_branch} yet; snapshotting the checkout's copy"
    cp config/models.json "$mdest"
fi
chmod 0444 "$mdest"
echo "SW_MODELS_FILE=$mdest" >> "$GITHUB_ENV"
echo "SW_AGENT_POLICY=$dest" >> "$GITHUB_ENV"
