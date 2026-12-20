#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright sw-test-all — Run every test suite, report the FULL result   ║
# ║  Auto-discovers scripts/*-test.sh · isolates each suite · never aborts   ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
#
# Why this exists:
#   `npm test` used to be a single `&&` chain of 142 `bash scripts/*-test.sh`
#   invocations. Two structural problems with that:
#     1. The first failing suite aborted the chain, so every suite after it
#        never ran — a green-to-red flip hid the state of ~96 other suites.
#     2. The chain was hand-maintained, so 20 test files on disk were never
#        referenced and therefore never executed at all.
#   This runner auto-discovers suites and runs each one independently, so the
#   summary reflects the whole repo instead of "everything up to the first
#   break".
#
# Usage:
#   bash scripts/sw-test-all.sh                 # all discovered suites
#   bash scripts/sw-test-all.sh --pattern lib   # only suites matching 'lib'
#   bash scripts/sw-test-all.sh --timeout 60    # per-suite limit (default 150s)
#   bash scripts/sw-test-all.sh --jobs 4        # run 4 suites concurrently (default: SW_TEST_JOBS or 1)
#   bash scripts/sw-test-all.sh --list          # print discovered suites, exit
#   bash scripts/sw-test-all.sh scripts/x-test.sh   # only the named suite files
#   npm test -- src/a.test.ts                   # *.test.ts files go to `bun test`
#
# Named files are how the acceptance stage runs one test file (`npm test -- {file}`, ADR-0015).
#
# Exit codes: 0 = all suites passed · 1 = at least one failed or timed out

set -uo pipefail   # deliberately NOT -e: a failing suite is data, not a crash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ─── Colors (match shipwright theme; disabled when not a TTY) ───────────────
if [[ -t 1 ]]; then
    GREEN='\033[38;2;74;222;128m'; RED='\033[38;2;248;113;113m'
    YELLOW='\033[38;2;250;204;21m'; PURPLE='\033[38;2;168;85;247m'
    DIM='\033[2m'; BOLD='\033[1m'; RESET='\033[0m'
else
    GREEN=''; RED=''; YELLOW=''; PURPLE=''; DIM=''; BOLD=''; RESET=''
fi

# ─── Options ────────────────────────────────────────────────────────────────
# 300s, not a tighter value: the heavy suites are legitimately slow rather than
# hung — sw-loop-test alone takes ~180s and passes. A 150s default reported it
# as TIMEOUT, which reads identically to "broken" and hides a green suite.
TIMEOUT=300
PATTERN=''
# SW_TEST_JOBS sets the default concurrency (the CI pipeline sets it, so its build loop's test gate,
# which runs `npm test` with no flags, does not run 190 suites one at a time). --jobs wins.
JOBS="${SW_TEST_JOBS:-1}"
LIST_ONLY=0
FILES=()
[[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || { echo "SW_TEST_JOBS must be a positive integer" >&2; exit 2; }
while [[ $# -gt 0 ]]; do
    case "$1" in
        --timeout) TIMEOUT="${2:?--timeout needs a value}"; shift 2 ;;
        --pattern) PATTERN="${2:?--pattern needs a value}"; shift 2 ;;
        --jobs)    JOBS="${2:?--jobs needs a value}"; shift 2 ;;
        --list)    LIST_ONLY=1; shift ;;
        -h|--help) sed -n '2,28p' "${BASH_SOURCE[0]}"; exit 0 ;;
        -*) echo "unknown option: $1" >&2; exit 2 ;;
        *)  FILES+=("$1"); shift ;;
    esac
done

# Named TypeScript test files run under bun alone; a bash suite cannot be mixed in.
TS_FILES=0
for f in ${FILES[@]+"${FILES[@]}"}; do
    [[ -f "$f" ]] || { echo "no such test file: $f" >&2; exit 2; }
    case "$f" in
        *.test.ts) TS_FILES=$((TS_FILES + 1)) ;;
        *-test.sh) ;;
        *) echo "not a test file (want *-test.sh or *.test.ts): $f" >&2; exit 2 ;;
    esac
done
if [[ $TS_FILES -gt 0 ]]; then
    [[ $TS_FILES -eq ${#FILES[@]} ]] || { echo "cannot mix *.test.ts and *-test.sh files" >&2; exit 2; }
    exec bun test "${FILES[@]}"
fi

RESULTS_DIR="${TMPDIR:-/tmp}/sw-test-all.$$"
mkdir -p "$RESULTS_DIR/logs"

# Run every suite against a private tmux server. Several suites create and kill
# windows; inherited $TMUX would point them at the developer's live session (and
# whatever is running in it). TMUX_TMPDIR gives children their own socket dir.
unset TMUX TMUX_PANE
export TMUX_TMPDIR="$RESULTS_DIR/tmux"
mkdir -p "$TMUX_TMPDIR"
_sw_test_all_cleanup() {
    # Subshells (watchdog, parallel workers) must never delete the parent's RESULTS_DIR.
    if [[ -n "${BASHPID:-}" && "$BASHPID" != "$$" ]]; then
        return 0
    fi
    tmux kill-server 2>/dev/null || true
    rm -rf "$RESULTS_DIR"
}
trap _sw_test_all_cleanup EXIT

# ─── Discover suites ────────────────────────────────────────────────────────
# Auto-discovery is the fix for orphaned tests: any scripts/*-test.sh is run,
# so adding a test file is enough to get it executed.
SUITES=()
if [[ ${#FILES[@]} -gt 0 ]]; then
    SUITES=("${FILES[@]}")
else
    while IFS= read -r f; do
        [[ -n "$PATTERN" && "$f" != *"$PATTERN"* ]] && continue
        SUITES+=("$f")
    done < <(find "$SCRIPT_DIR" -maxdepth 1 -name '*-test.sh' -type f | sort)
fi

if [[ ${#SUITES[@]} -eq 0 ]]; then
    echo "no test suites discovered under $SCRIPT_DIR" >&2
    exit 2
fi

if [[ $LIST_ONLY -eq 1 ]]; then
    for s in "${SUITES[@]}"; do echo "$(basename "$s")"; done
    exit 0
fi

# ─── Portable per-suite timeout ─────────────────────────────────────────────
# macOS ships no coreutils `timeout`, and a hung suite must not stall the run.
# A watchdog subshell SIGKILLs the suite if it outlives $TIMEOUT.
run_one() {
    local suite="$1"
    local name; name="$(basename "$suite" .sh)"
    local log="$RESULTS_DIR/logs/$name.log"
    local start end rc dur

    local suite_home="$RESULTS_DIR/home/$name"
    mkdir -p "$suite_home"

    start=$(date +%s)
    # `set -m` puts the suite in its own process group so the watchdog can kill
    # the WHOLE tree. Killing just the suite PID leaves its children running:
    # sw-e2e-system-test spawns sw-pipeline.sh which spawns sw-loop.sh, and
    # those survived for over an hour after the suite was killed, piling up
    # across runs and stealing CPU from later suites.
    set -m
    HOME="$suite_home" GIT_CONFIG_GLOBAL=/dev/null bash "$suite" >"$log" 2>&1 &
    local pid=$!
    set +m
    # The watchdog's sleep is killed with it and holds no output pipe: a sleep left behind kept a
    # caller's $(...) or pipe open for the whole timeout after the suite had finished.
    (
        trap - EXIT
        nap=""
        trap '[[ -n "$nap" ]] && kill "$nap" 2>/dev/null; exit 0' TERM
        sleep "$TIMEOUT" &
        nap=$!
        wait "$nap"
        # Negative PID = process group. TERM first so traps can clean up temp
        # dirs, then KILL whatever ignored it.
        kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
        sleep 2
        kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
    ) </dev/null >/dev/null 2>&1 &
    local watchdog=$!
    wait "$pid" 2>/dev/null; rc=$?
    kill "$watchdog" 2>/dev/null; wait "$watchdog" 2>/dev/null
    # Reap stragglers on the normal path too — a suite can exit 0 while leaving
    # a backgrounded child behind.
    kill -KILL -"$pid" 2>/dev/null || true
    end=$(date +%s); dur=$((end - start))

    # 143 = SIGTERM (watchdog's first signal), 137 = SIGKILL (its follow-up).
    # Only call it a TIMEOUT if we actually reached the limit, so a genuine
    # in-suite kill (OOM, self-inflicted) is still reported as a failure.
    local status
    if [[ ( $rc -eq 137 || $rc -eq 143 ) && $dur -ge $TIMEOUT ]]; then
        status=TIMEOUT
    elif [[ $rc -eq 0 ]]; then
        status=PASS
    else
        status="FAIL:$rc"
    fi

    printf '%s\t%s\t%s\n' "$name" "$status" "$dur" >>"$RESULTS_DIR/results.tsv"

    case "$status" in
        PASS)    printf "  ${GREEN}✓${RESET} %-46s ${DIM}%ss${RESET}\n" "$name" "$dur" ;;
        TIMEOUT) printf "  ${YELLOW}⧗${RESET} %-46s ${YELLOW}TIMEOUT after %ss${RESET}\n" "$name" "$dur" ;;
        *)       printf "  ${RED}✗${RESET} %-46s ${RED}exit %s${RESET} ${DIM}%ss${RESET}\n" "$name" "$rc" "$dur" ;;
    esac
}

# ─── Header ─────────────────────────────────────────────────────────────────
printf "\n${PURPLE}${BOLD}  SHIPWRIGHT TEST SUITE${RESET}\n"
printf "${DIM}  ──────────────────────────────────────────${RESET}\n"
printf "${DIM}  %s suites · %ss timeout · %s job(s)${RESET}\n\n" \
    "${#SUITES[@]}" "$TIMEOUT" "$JOBS"

: >"$RESULTS_DIR/results.tsv"
RUN_START=$(date +%s)

if [[ "$JOBS" -gt 1 ]]; then
    # Bounded concurrency: hold at most $JOBS suites in flight.
    for suite in "${SUITES[@]}"; do
        while [[ $(jobs -rp | wc -l) -ge $JOBS ]]; do wait -n 2>/dev/null || sleep 0.2; done
        run_one "$suite" &
    done
    wait
else
    for suite in "${SUITES[@]}"; do run_one "$suite"; done
fi

RUN_END=$(date +%s)

# ─── Summary ────────────────────────────────────────────────────────────────
passed=$(awk -F'\t' '$2=="PASS"'    "$RESULTS_DIR/results.tsv" | wc -l | tr -d ' ')
timedout=$(awk -F'\t' '$2=="TIMEOUT"' "$RESULTS_DIR/results.tsv" | wc -l | tr -d ' ')
failed=$(awk -F'\t' '$2 ~ /^FAIL/'  "$RESULTS_DIR/results.tsv" | wc -l | tr -d ' ')
total=$(wc -l < "$RESULTS_DIR/results.tsv" | tr -d ' ')

printf "\n${DIM}  ══════════════════════════════════════════${RESET}\n\n"
if [[ $failed -gt 0 || $timedout -gt 0 ]]; then
    # Echo the tail of each failing suite's log. The per-suite logs live in a
    # temp dir the EXIT trap removes, so on CI the summary was the only thing
    # that survived — you could see WHICH suites failed but never why, which
    # made a Linux-only failure impossible to diagnose without pushing commits
    # to probe. $FAIL_LOG_LINES=0 suppresses this for a quiet local run.
    fail_log_lines="${FAIL_LOG_LINES:-25}"
    if [[ "$fail_log_lines" -gt 0 ]]; then
        while IFS=$'\t' read -r fname fstatus _; do
            [[ "$fstatus" == "PASS" ]] && continue
            local_log="$RESULTS_DIR/logs/$fname.log"
            if [[ -s "$local_log" ]]; then
                fail_lines=$(sed "s/$(printf '\033')\[[0-9;]*m//g" "$local_log" 2>/dev/null | grep -E '^ *✗ |FAIL:' || true)
                if [[ -n "$fail_lines" ]]; then
                    printf "\n${RED}${BOLD}── %s failing assertions ──${RESET}\n" "$fname"
                    printf '%s\n' "$fail_lines" | sed 's/^/    /'
                fi
            fi
            printf "\n${RED}${BOLD}━━━ %s (%s) — last %s lines ━━━${RESET}\n" \
                "$fname" "$fstatus" "$fail_log_lines"
            tail -n "$fail_log_lines" "$local_log" 2>/dev/null \
                | sed 's/^/    /' || printf "    (no log captured)\n"
        done < "$RESULTS_DIR/results.tsv"
        printf "\n"
    fi

    printf "  ${RED}${BOLD}FAILING SUITES${RESET}\n"
    awk -F'\t' '$2!="PASS" {printf "    %-46s %s\n", $1, $2}' "$RESULTS_DIR/results.tsv"
    printf "\n"
fi
printf "  ${GREEN}${BOLD}%s${RESET} passed  ${RED}${BOLD}%s${RESET} failed  ${YELLOW}${BOLD}%s${RESET} timed out  ${DIM}(%s suites, %ss)${RESET}\n\n" \
    "$passed" "$failed" "$timedout" "$total" "$((RUN_END - RUN_START))"

# Persist the machine-readable result before the EXIT trap clears the temp dir.
if [[ -n "${SW_TEST_REPORT:-}" ]]; then
    cp "$RESULTS_DIR/results.tsv" "$SW_TEST_REPORT" && \
        printf "${DIM}  report: %s${RESET}\n\n" "$SW_TEST_REPORT"
fi

[[ $failed -eq 0 && $timedout -eq 0 ]] || exit 1
exit 0
