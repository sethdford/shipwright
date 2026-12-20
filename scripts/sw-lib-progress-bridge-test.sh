#!/usr/bin/env bash
# sw-lib-progress-bridge-test.sh — hermetic: a fake Bun answers the verdict; a temporary git repo
# supplies the diff and commit signals. No GitHub, no tmux, no model.
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"

print_test_header "Lib: progress-bridge & Watchdog Progress Signal Tests"
sw_test_isolate "sw-lib-progress-bridge-test"
trap sw_test_teardown EXIT

FAKE="$TEST_TEMP_DIR/fakebun"
cat > "$FAKE" <<'FAKE_EOF'
#!/usr/bin/env bash
if [[ "${2:-}" == "failure" ]]; then echo '{"class":"execution","fingerprint":"execution:beef","action":"escalate","reason":"x"}'; exit 3; fi
case "$FAKE_VERDICT" in
  stalled) echo '{"kind":"stalled","reasons":["x"]}'; exit 3 ;;
  error) exit 1 ;;
  *) echo "{\"kind\":\"$FAKE_VERDICT\",\"reasons\":[]}"; exit 0 ;;
esac
FAKE_EOF
chmod +x "$FAKE"

REPO="$TEST_TEMP_DIR/repo"
mkdir -p "$REPO"
git -C "$REPO" init -q
git -C "$REPO" -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m base
BASE=$(git -C "$REPO" rev-parse HEAD)

export SW_BUN="$FAKE" PROJECT_ROOT="$REPO" LOOP_START_COMMIT="$BASE"
export PROGRESS_HISTORY_FILE="$TEST_TEMP_DIR/hist.json"
export PROGRESS_LAST_FILE="$TEST_TEMP_DIR/last" PROGRESS_MARKER_FILE="$TEST_TEMP_DIR/marker"
export GITHUB_RUN_ID=38744601038
source "$SCRIPT_DIR/lib/progress-bridge.sh"

printf 'a\nb\n' > "$REPO/file.txt"
assert_eq "uncommitted edits are not counted (the loop commits per iteration)" "0 0" "$(_progress_git_signals)"
git -C "$REPO" add file.txt && git -C "$REPO" -c user.email=t@example.com -c user.name=t commit -q -m one
assert_eq "a commit since the loop started is counted with its lines" "2 1" "$(_progress_git_signals)"

TEST_OUTPUT="FAIL suite: 2 failing"
FAKE_VERDICT=progressing progress_bridge_record 1 false
assert_eq "red tests record a snapshot and an assessor 'progressing' passes through" "progressing" "$PROGRESS_VERDICT"
assert_eq "the red-test fingerprint comes from the TS classifier" "execution:beef" "$(jq -r '.[0].errorFingerprint' "$PROGRESS_HISTORY_FILE")"
assert_eq "the history records the commit count" "1" "$(jq -r '.[0].newCommits' "$PROGRESS_HISTORY_FILE")"

FAKE_VERDICT=stalled progress_bridge_record 2 false
assert_eq "an assessor stall (exit 3) is reported as stalled" "stalled" "$PROGRESS_VERDICT"
FAKE_VERDICT=error progress_bridge_record 3 false
assert_eq "an assessor error counts as no progress, never progressing" "plateau" "$PROGRESS_VERDICT"

PROGRESS_RECORDED="false"
FAKE_VERDICT=stalled progress_bridge_record 4 ""
assert_eq "no test signal: nothing is recorded" "progressing" "$PROGRESS_VERDICT"
assert_eq "no test signal: the history is not appended" "3" "$(jq length "$PROGRESS_HISTORY_FILE")"

FAKE_VERDICT=progressing progress_bridge_record 5 true
progress_bridge_marker plateau
assert_contains "the marker is run-scoped to the CI run" "$(cat "$PROGRESS_MARKER_FILE")" "SHIPWRIGHT-PROGRESS: 38744601038 none verdict=plateau"
progress_bridge_marker progressing
assert_eq "a progressing verdict stamps an ISO time" "true" \
    "$(grep -qE 'SHIPWRIGHT-PROGRESS: 38744601038 [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z verdict=progressing' "$PROGRESS_MARKER_FILE" && echo true || echo false)"
STAMP=$(cat "$PROGRESS_LAST_FILE")
PROGRESS_RECORDED="false"
progress_bridge_marker plateau
assert_eq "an unrecorded iteration does not rewrite the marker" "true" \
    "$(grep -q "verdict=progressing" "$PROGRESS_MARKER_FILE" && echo true || echo false)"
PROGRESS_RECORDED="true"
progress_bridge_marker plateau
assert_contains "a plateau keeps the last movement time" "$(cat "$PROGRESS_MARKER_FILE")" "$STAMP"

# W2-06 (#8570, #8594): verify fast.json build wall-clock cap <= 60 min & watchdog ignores timer heartbeats
FAST_CAP=$(jq -r '(.stages[] | select(.id == "build") | .config.max_minutes) // 0' "$SCRIPT_DIR/../templates/pipelines/fast.json")
assert_eq "fast.json build wall-clock cap is 60 min (<= 60)" "60" "$FAST_CAP"

# Simulate watchdog signal selector with fresh heartbeat + 90-min-old progress -> silent >= 45m (stuck)
COMMENTS_JSON='[
  {"body": "<!-- SHIPWRIGHT-PROGRESS: 55501 2026-12-20T10:30:00Z verdict=plateau -->\n<!-- SHIPWRIGHT-ALIVE: 2026-12-20T11:55:00Z -->", "createdAt": "2026-12-20T11:55:00Z"},
  {"body": "<!-- SHIPWRIGHT-HEARTBEAT: 2026-12-20T11:58:00Z:running -->", "createdAt": "2026-12-20T11:58:00Z"}
]'
RUN_ID="55501"
CREATED_AT="2026-12-20T10:00:00Z"
PROGRESS_MARKER=$(jq -r --arg r "$RUN_ID" '[.[] | .body | strings | select(contains("SHIPWRIGHT-PROGRESS: \($r) "))] | last // ""' <<<"$COMMENTS_JSON")
PROGRESS_DATE=$(sed -n 's/.*SHIPWRIGHT-PROGRESS: [^ ]* \([0-9T:Z-]*\).*/\1/p' <<<"$PROGRESS_MARKER" | tail -1)
STAGE_DATE=$(jq -r '[.[] | select(.body | contains("SHIPWRIGHT-STAGE")) | .createdAt] | last // ""' <<<"$COMMENTS_JSON")
START_DATE=$(jq -r --arg m "SHIPWRIGHT-RUN-ID: $RUN_ID" '[.[] | select(.body | contains($m)) | .createdAt] | last // ""' <<<"$COMMENTS_JSON")
LAST_SIGNAL_DATE=$(printf '%s\n' "$PROGRESS_DATE" "$STAGE_DATE" "$START_DATE" "$CREATED_AT" | grep -E '^[0-9]{4}-' | sort | tail -1)
assert_eq "watchdog ignores fresh timer heartbeat and uses 90m-old progress timestamp" "2026-12-20T10:30:00Z" "$LAST_SIGNAL_DATE"

print_test_results
