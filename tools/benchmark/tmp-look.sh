#!/usr/bin/env bash
set -uo pipefail
bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1
python3 -m venv "$RUNNER_TEMP/harbor"
"$RUNNER_TEMP/harbor/bin/pip" install --quiet harbor==0.31.0
export PATH="$RUNNER_TEMP/harbor/bin:$PATH" PYTHONPATH="$PWD/tools/benchmark"
W="$RUNNER_TEMP/w"; mkdir -p "$W/src" "$W/d"
harbor dataset download ibragim-badertdinov/swe-rebench-07-2026 --output-dir "$W/d" >/dev/null
cp -r "$(find "$W/d" -maxdepth 4 -type d -name "$TASK" | head -1)" "$W/src/"
bun tools/benchmark/prepare-tasks.ts "$W/src" "$W/tasks"
echo x >"$W/bundle"
cat >"$W/argv.ts" <<TS
import { harborArgv } from "$PWD/tools/benchmark/harbor.ts";
console.log(harborArgv({task: "$W/tasks/$TASK", contestant: "plain-claude", bundle: "$W/bundle", jobs: "$W/jobs", name: "x"}).join("\n"));
TS
bun "$W/argv.ts" >"$W/argv"
mapfile -t A <"$W/argv"
echo "== host"; cat /etc/resolv.conf
"${A[@]}" >"$W/out" 2>&1 &
harbor=$!
side=""
while kill -0 $harbor 2>/dev/null; do
    if [[ -z "$side" ]]; then
        side="$(docker ps --format '{{.Names}}' | grep sidecar | head -1)"
        [[ -z "$side" ]] || { docker logs -f "$side" >"$W/side.log" 2>&1 & }
    else
        {
            date -u +%T
            docker exec "$side" sh -c 'cat /opt/egress-sidecar/dns-allowlist.txt; nft list ruleset | grep -c .; ps | grep -c gost; free -m | sed -n 2p' 2>&1
            main="$(docker ps --format '{{.Names}}' | grep -- '-main-' | head -1)"
            docker exec "$main" sh -c 'timeout 8 getent ahosts api.anthropic.com | head -2; echo "getent $?"' 2>&1
        } >>"$W/watch.log"
    fi
    sleep 6
done
main_end="$(tail -c 1500 "$W/out")"
echo "== container resolv"; echo "$main_end"
echo "== watch"; tail -120 "$W/watch.log"
echo "== sidecar dns, last"; grep -i dns "$W/side.log" | tail -25 | cut -c1-900
echo "== sidecar warnings"; grep -iE '"level":"(warn|error|fatal)' "$W/side.log" | sort | uniq -c | tail -20 | cut -c1-500
echo "== result"; find "$W/jobs" -name claude-code.txt -exec tail -c 900 {} \;
