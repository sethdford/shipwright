#!/usr/bin/env bash
# Copies what may be published of a run: Harbor's verdicts, Shipwright's log, each change and the agents' steps
# as numbers. Never a transcript.
#
#   keep-results.sh <jobs folder> <new folder>
#
# A file that holds the account's token, or the key that Pi pays with, is left out, and the script then fails so that somebody looks.
set -euo pipefail

jobs="$1" out="$2" leaked=0
[[ -d "$jobs" ]] || exit 0
# So that there is always something to go on from, also when the budget ended before the first try.
mkdir -p "$out" && date -u >"$out/played.txt"
while IFS= read -r file; do
    if grep -qF -e "${CLAUDE_CODE_OAUTH_TOKEN:?the token to look for}" ${BENCH_PI_API_KEY:+-e "$BENCH_PI_API_KEY"} -- "$jobs/$file"; then
        echo "left out, because it holds the account's token or key: $file" >&2
        leaked=1
        continue
    fi
    mkdir -p "$out/$(dirname "$file")"
    cp "$jobs/$file" "$out/$file"
done < <(cd "$jobs" && find . -mindepth 3 \( -name result.json -o -name pipeline.log -o -name change.patch -o -name steps.json -o -name attacks.json \) -type f)
exit "$leaked"
