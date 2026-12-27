#!/usr/bin/env bash
# Waits until the Homebrew tap offers a version. A dispatch to the tap answers "accepted" whatever
# happens there afterwards: the tap failed every update for two months while releases stayed green.
#
# Usage: scripts/ci/wait-for-homebrew-tap.sh <version> [tries] [seconds between tries]
set -euo pipefail

WANTED="${1:?usage: wait-for-homebrew-tap.sh <version> [tries] [seconds]}"
TRIES="${2:-40}"
PAUSE="${3:-30}"
TAP="sethdford/homebrew-shipwright"
offered="unknown"

for ((try = 1; try <= TRIES; try++)); do
    if formula="$(gh api -H "Accept: application/vnd.github.raw" "repos/$TAP/contents/Formula/shipwright.rb")"; then
        offered="$(sed -n 's/^  version "\(.*\)"$/\1/p' <<<"$formula")"
    fi
    if [[ "$offered" == "$WANTED" ]]; then
        echo "The Homebrew tap offers $WANTED"
        exit 0
    fi
    [[ "$try" -eq "$TRIES" ]] || sleep "$PAUSE"
done

echo "::error::The Homebrew tap still offers $offered, not $WANTED. See https://github.com/$TAP/actions" >&2
exit 1
