#!/usr/bin/env bash
# Downloads one part of the benchmark's tasks and closes their network for the contestants.
#
#   get-tasks.sh pilot|learning|measured <part>/<parts> <new folder>
#
# Prints which share of all tasks this part has, for its share of the budget. It can be 0.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
set="$1" part="$2" out="$3"
case "$set" in
    pilot | learning) dataset="ibragim-badertdinov/swe-rebench-07-2026" ;;
    measured) dataset="ibragim-badertdinov/swe-rebench-11-2026@2026-11" ;;
    *) echo "get-tasks: the set is pilot, learning or measured, not $set" >&2; exit 2 ;;
esac

work="$(mktemp -d)"
harbor dataset download "$dataset" --output-dir "$work" >&2
from="$(find "$work" -mindepth 2 -maxdepth 3 -name task.toml -print -quit)"
from="$(dirname "$(dirname "$from")")"
if [[ -f "$here/$set-tasks.txt" ]]; then
    mkdir "$work/$set"
    while read -r task; do mv "$from/$task" "$work/$set/"; done <"$here/$set-tasks.txt"
    from="$work/$set"
fi

mkdir -p "$out"
bun "$here/prepare-tasks.ts" "$from" "$out/tasks" --shard "$part" >"$out/names.txt"
mkdir -p "$out/tasks"
all="$(find "$from" -mindepth 2 -maxdepth 2 -name task.toml | wc -l)"
jq -n --argjson here "$(wc -l <"$out/names.txt")" --argjson all "$all" '$here / $all'
