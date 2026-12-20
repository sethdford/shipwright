# daemon-patrol.sh — Patrol and patrol_* (for sw-daemon.sh)
# Source from sw-daemon.sh. Requires state, helpers.
[[ -n "${_DAEMON_PATROL_LOADED:-}" ]] && return 0
_DAEMON_PATROL_LOADED=1
# shellcheck source=safety-gates.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/safety-gates.sh"

# Ensure NO_GITHUB is set (parent sw-daemon.sh / sw-pipeline.sh normally sets it,
# but under set -u bare references crash if this file is sourced standalone).
NO_GITHUB="${NO_GITHUB:-false}"
DAEMON_DIR="${DAEMON_DIR:-${HOME}/.shipwright}"
EVENTS_FILE="${EVENTS_FILE:-${HOME}/.shipwright/events.jsonl}"

# Defaults for patrol configuration (normally set by sw-daemon.sh, but must be
# safe under set -u when this file is sourced in other contexts like tests).
PATROL_INTERVAL="${PATROL_INTERVAL:-3600}"
PATROL_MAX_ISSUES="${PATROL_MAX_ISSUES:-5}"
PATROL_LABEL="${PATROL_LABEL:-auto-patrol}"
PATROL_DRY_RUN="${PATROL_DRY_RUN:-false}"
PATROL_AUTO_WATCH="${PATROL_AUTO_WATCH:-false}"
PATROL_FAILURES_THRESHOLD="${PATROL_FAILURES_THRESHOLD:-3}"
PATROL_DORA_ENABLED="${PATROL_DORA_ENABLED:-true}"
PATROL_UNTESTED_ENABLED="${PATROL_UNTESTED_ENABLED:-true}"
PATROL_RETRY_ENABLED="${PATROL_RETRY_ENABLED:-true}"
PATROL_RETRY_THRESHOLD="${PATROL_RETRY_THRESHOLD:-2}"

# ─── Decision Engine Signal Mode ─────────────────────────────────────────────
# When DECISION_ENGINE_ENABLED=true, patrol writes candidates to the pending
# signals file instead of creating GitHub issues directly. The decision engine
# collects, scores, and acts on these signals with tiered autonomy.
SIGNALS_PENDING_FILE="${HOME}/.shipwright/signals/pending.jsonl"

_patrol_emit_signal() {
    local id="$1" signal="$2" category="$3" title="$4" description="$5"
    local risk="${6:-50}" confidence="${7:-0.80}" dedup_key="$8"
    mkdir -p "$(dirname "$SIGNALS_PENDING_FILE")"
    local ts
    ts=$(now_iso)
    local candidate
    candidate=$(jq -n \
        --arg id "$id" --arg signal "$signal" --arg category "$category" \
        --arg title "$title" --arg desc "$description" \
        --argjson risk "$risk" --arg conf "$confidence" \
        --arg dedup "$dedup_key" --arg ts "$ts" \
        '{id:$id, signal:$signal, category:$category, title:$title, description:$desc, evidence:{}, risk_score:$risk, confidence:$conf, dedup_key:$dedup, collected_at:$ts}')
    echo "$candidate" >> "$SIGNALS_PENDING_FILE"
}

patrol_build_labels() {
    local check_label="$1"
    local labels="${PATROL_LABEL},${check_label}"
    if [[ "$PATROL_AUTO_WATCH" == "true" && -n "${WATCH_LABEL:-}" ]]; then
        labels="${labels},${WATCH_LABEL}"
    fi
    echo "$labels"
}

# ─── Docs Auto-Sync (never commits to the checked-out branch) ────────────────

# Branch patrol syncs docs onto. Patrol's commits carry the patrol identity (author and
# committer) and the trailer below. Any other commit on that branch is user work: the branch is
# never reset or deleted over it, and the run is skipped.
PATROL_DOCS_SYNC_BRANCH="shipwright/docs-sync"
PATROL_DOCS_SYNC_SUBJECT="docs: auto-sync stale documentation sections"
PATROL_DOCS_SYNC_TRAILER="Shipwright-Patrol: docs-sync"
PATROL_DOCS_SYNC_NAME="shipwright-patrol"
PATROL_DOCS_SYNC_EMAIL="patrol@shipwright.invalid"
# Suffixes of the pid record and marker that sit beside each temp worktree dir.
PATROL_DOCS_SYNC_PIDFILE=".pid"
PATROL_DOCS_SYNC_MARKER=".marker"
# A lock older than this is stolen even if its pid is alive (backstop for pid reuse).
PATROL_DOCS_SYNC_LOCK_MAX_SECONDS="${PATROL_DOCS_SYNC_LOCK_MAX_SECONDS:-7200}"
# A lock with no readable record is live only while younger than this.
PATROL_DOCS_SYNC_RECORDLESS_LOCK_SECONDS=30

# Sets DP_SELF_PID to the pid of the current subshell. Call it as a simple command inside the
# subshell, never inside $(...), which forks another level. On bash 4+ that is BASHPID. On bash
# 3.2 a child sh started here has this shell as its PPID; that pid is handed back through a temp
# file created with mktemp in dir $1. The name must be unique per call: $$ is the parent shell's
# pid, so runs started from one parent shared a name, and one run's rm removed the file before the
# other read it (rc=1 under contention, #8658).
patrol_docs_autosync_self_pid() {
    local dir="$1" tmp
    if [[ "${BASH_VERSINFO[0]:-3}" -ge 4 ]]; then
        DP_SELF_PID="$BASHPID"
        return 0
    fi
    tmp=$(mktemp "$dir/shipwright-docs-sync.selfpid.XXXXXX") || return 1
    if ! sh -c 'echo $PPID' > "$tmp"; then
        rm -f "$tmp"
        return 1
    fi
    if ! read -r DP_SELF_PID < "$tmp"; then
        rm -f "$tmp"
        return 1
    fi
    rm -f "$tmp"
}

# Prints a stable host identifier for the lock (/etc/machine-id, macOS LocalHostName, or hostname).
patrol_docs_autosync_host() {
    local host=""
    if [[ -r /etc/machine-id ]]; then host=$(tr -d ' \n' < /etc/machine-id 2>/dev/null || true); fi
    if [[ -z "$host" ]] && command -v scutil >/dev/null 2>&1; then host=$(scutil --get LocalHostName 2>/dev/null | tr -d ' ' || true); fi
    [[ -n "$host" ]] || host=$(hostname 2>/dev/null | tr -d ' ' || true)
    echo "${host:-unknown}"
}

# Removes a moved-aside lock entry (symlink or legacy directory, including non-empty *.lock.stale.*).
patrol_docs_autosync_remove_entry() {
    local entry="$1"
    if [[ -d "$entry" && ! -L "$entry" ]]; then
        rm -f "$entry/pid"; rmdir "$entry" 2>/dev/null || { [[ "$entry" == *.lock.stale.* ]] && rm -rf "$entry" 2>/dev/null || true; }
    else rm -f "$entry"; fi
}

# Writes content to dest atomically: a temp file in the same directory, then mv.
patrol_docs_autosync_write_atomic() {
    local dest="$1" content="$2" tmp
    tmp="${dest}.tmp.${DP_SELF_PID}"
    printf '%s\n' "$content" > "$tmp" && mv -f "$tmp" "$dest"
}

# Prints the "pid epoch host" record of the lock at $1. A lock is a symlink whose target is the
# record, created with the record in place. A legacy lock is a directory with the record in its pid
# file. Legacy records have no host field.
patrol_docs_autosync_lock_record() {
    local lock="$1"
    if [[ -L "$lock" ]]; then
        readlink "$lock" 2>/dev/null || true
    elif [[ -d "$lock" ]]; then
        cat "$lock/pid" 2>/dev/null || true
    fi
}

# Returns 0 when the lock at $1 is live. Live means the record is younger than
# PATROL_DOCS_SYNC_LOCK_MAX_SECONDS and either its pid is alive on this host, or it was written by
# another host (kill -0 cannot see those pids, so such a lock is live until it reaches the age cap).
# A lock with no readable record is live only while its mtime is at most
# PATROL_DOCS_SYNC_RECORDLESS_LOCK_SECONDS old.
patrol_docs_autosync_lock_is_live() {
    local lock="$1" line pid rest epoch host now mt
    line=$(patrol_docs_autosync_lock_record "$lock")
    now=$(date +%s)
    if [[ -z "$line" ]]; then
        mt=$(stat -c %Y "$lock" 2>/dev/null) || mt=$(stat -f %m "$lock" 2>/dev/null) || mt=0
        case "$mt" in ''|*[!0-9]*) mt=0 ;; esac
        [[ $((now - mt)) -le "$PATROL_DOCS_SYNC_RECORDLESS_LOCK_SECONDS" ]]
        return
    fi
    pid="${line%% *}"
    rest="${line#* }"
    epoch="${rest%% *}"
    host=""
    if [[ "$rest" == *" "* ]]; then
        host="${rest#* }"
    fi
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    case "$epoch" in ''|*[!0-9]*) return 1 ;; esac
    [[ $((now - epoch)) -lt "$PATROL_DOCS_SYNC_LOCK_MAX_SECONDS" ]] || return 1
    if [[ -n "$host" && "$host" != "$(patrol_docs_autosync_host)" ]]; then
        return 0
    fi
    kill -0 "$pid" 2>/dev/null
}

# Acquires the lock at $1 for this run. The record is in place before the lock becomes visible,
# so no other run ever sees a half-written lock. A stale lock is moved aside under a unique name,
# and the move is kept only when the moved entry is the stale record that was inspected. The moved
# entry is removed in both outcomes, so no "<lock>.stale.<pid>" is left behind.
# Returns 0 when acquired, 1 when another live run holds it or the lock could not be taken.
patrol_docs_autosync_acquire_lock() {
    local lock="$1" rec old_rec stale moved_rec
    rec="$DP_SELF_PID $(date +%s) $(patrol_docs_autosync_host)"
    # ln -s onto an existing directory would create the link inside it and report success, so an
    # existing path (of any kind) goes straight to the stale check.
    if [[ ! -e "$lock" && ! -L "$lock" ]] && ln -s "$rec" "$lock" 2>/dev/null; then
        return 0
    fi
    if patrol_docs_autosync_lock_is_live "$lock"; then
        return 1
    fi
    old_rec=$(patrol_docs_autosync_lock_record "$lock")
    stale="${lock}.stale.${DP_SELF_PID}"
    mv "$lock" "$stale" 2>/dev/null || return 1
    moved_rec=$(patrol_docs_autosync_lock_record "$stale")
    if [[ "$moved_rec" != "$old_rec" ]]; then
        # The entry moved was not the stale lock we inspected. Put it back if the path is free.
        if [[ -n "$moved_rec" ]]; then
            ln -s "$moved_rec" "$lock" 2>/dev/null || true
        fi
        patrol_docs_autosync_remove_entry "$stale"
        return 1
    fi
    patrol_docs_autosync_remove_entry "$stale"
    [[ ! -e "$lock" && ! -L "$lock" ]] && ln -s "$rec" "$lock" 2>/dev/null
}

# Prints the first of origin/HEAD, origin/main, origin/master that resolves to a commit.
# Fails when none does, so the caller skips instead of guessing.
patrol_docs_autosync_base_ref() {
    local repo_root="$1" head_ref cand
    head_ref=$(git -C "$repo_root" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)
    for cand in "$head_ref" origin/main origin/master; do
        [[ -n "$cand" ]] || continue
        if git -C "$repo_root" rev-parse --verify -q "refs/remotes/${cand}^{commit}" >/dev/null 2>&1; then
            echo "$cand"
            return 0
        fi
    done
    return 1
}

# Prints how many commits on the docs-sync branch above base were not made by patrol. A commit is
# patrol's only when both author and committer are the patrol identity and the body has the
# trailer. Returns 1 when the check itself fails; the caller treats that as foreign.
patrol_docs_autosync_foreign_commits() {
    local repo_root="$1" base_ref="$2" shas sha meta name email cname cemail body n=0
    if ! git -C "$repo_root" rev-parse --verify -q "refs/heads/$PATROL_DOCS_SYNC_BRANCH" >/dev/null 2>&1; then
        echo 0
        return 0
    fi
    shas=$(git -C "$repo_root" rev-list "${base_ref}..refs/heads/$PATROL_DOCS_SYNC_BRANCH") || return 1
    for sha in $shas; do
        meta=$(git -C "$repo_root" show -s --format='%an%n%ae%n%cn%n%ce%n%B' "$sha") || return 1
        name="${meta%%$'\n'*}"; meta="${meta#*$'\n'}"
        email="${meta%%$'\n'*}"; meta="${meta#*$'\n'}"
        cname="${meta%%$'\n'*}"; meta="${meta#*$'\n'}"
        cemail="${meta%%$'\n'*}"; body="${meta#*$'\n'}"
        if [[ "$name" != "$PATROL_DOCS_SYNC_NAME" || "$email" != "$PATROL_DOCS_SYNC_EMAIL" \
            || "$cname" != "$PATROL_DOCS_SYNC_NAME" || "$cemail" != "$PATROL_DOCS_SYNC_EMAIL" ]]; then
            n=$((n + 1))
            continue
        fi
        case "$body" in
            *"$PATROL_DOCS_SYNC_TRAILER"*) ;;
            *) n=$((n + 1)) ;;
        esac
    done
    echo "$n"
}

# Removes worktrees that hold the docs-sync branch only when each one is a leftover of a dead run:
# a sw-docs-sync temp dir under the real TMPDIR whose pid record names a dead pid or is missing, or
# which has no pid record but has a marker. The pid record and the marker are siblings of the temp
# dir ("<dir>.pid", "<dir>.marker"), written before git worktree add, so a run killed at any later
# point still leaves them. Returns 2 without removing anything when any holder is the main
# worktree, an operator worktree, a live run, or a worktree with neither record.
patrol_docs_autosync_reap_leaked() {
    local repo_root="$1" tmp_real="$2" wl line path="" main_path="" victims="" holder p
    git -C "$repo_root" worktree prune >/dev/null 2>&1 || true
    wl=$(git -C "$repo_root" worktree list --porcelain) || return 1
    while IFS= read -r line; do
        case "$line" in
            "worktree "*)
                path="${line#worktree }"
                [[ -n "$main_path" ]] || main_path="$path"
                ;;
            "branch refs/heads/$PATROL_DOCS_SYNC_BRANCH")
                [[ "$path" != "$main_path" ]] || return 2
                case "$path" in
                    "$tmp_real"/sw-docs-sync.*) ;;
                    *) return 2 ;;
                esac
                if [[ -e "$path$PATROL_DOCS_SYNC_PIDFILE" ]]; then
                    holder=$(cat "$path$PATROL_DOCS_SYNC_PIDFILE" 2>/dev/null || true)
                    if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
                        return 2
                    fi
                elif [[ ! -e "$path$PATROL_DOCS_SYNC_MARKER" ]]; then
                    return 2
                fi
                victims="${victims}${path}"$'\n'
                ;;
        esac
    done <<< "$wl"
    while IFS= read -r p; do
        [[ -n "$p" ]] || continue
        git -C "$repo_root" worktree remove --force "$p" >/dev/null 2>&1 || return 1
        rm -f "$p$PATROL_DOCS_SYNC_PIDFILE" "$p$PATROL_DOCS_SYNC_MARKER"
    done <<< "$victims"
    git -C "$repo_root" worktree prune >/dev/null 2>&1 || true
}

# Cleanup for patrol_docs_autosync (EXIT trap). Does nothing unless this run holds the lock, so a
# run whose lock was stolen never touches the new holder's state. Otherwise it removes this run's
# temporary worktree and status file, deletes the docs-sync branch only when this run created or
# reset it and made no commit, then releases the lock.
patrol_docs_autosync_cleanup() {
    local repo_root="$1" wt="$2" drop_branch="$3" lock_path="$4" my_pid="$5" status_path="$6" held
    [[ -n "$lock_path" ]] || return 0
    held=$(patrol_docs_autosync_lock_record "$lock_path")
    [[ "${held%% *}" == "$my_pid" ]] || return 0
    if [[ -n "$wt" ]]; then
        git -C "$repo_root" worktree remove --force "$wt" >/dev/null 2>&1 || true
        git -C "$repo_root" worktree prune >/dev/null 2>&1 || true
        rmdir "$wt" 2>/dev/null || true
        rm -f "$wt$PATROL_DOCS_SYNC_PIDFILE" "$wt$PATROL_DOCS_SYNC_MARKER"
    fi
    if [[ "$drop_branch" == "1" ]]; then
        git -C "$repo_root" branch -D "$PATROL_DOCS_SYNC_BRANCH" >/dev/null 2>&1 || true
    fi
    [[ -z "$status_path" ]] || rm -f "$status_path"
    rm -f "$lock_path"
}

# Syncs stale AUTO documentation into a local commit on shipwright/docs-sync, built from the
# default origin branch in a temporary worktree. The caller's branch, HEAD, index and working tree
# are never touched, and nothing is pushed: pushing and opening a PR are GitHub writes that belong
# to the integrations adapter (AGENTS.md, F10).
# One run per repo: a lock under the git common dir (see patrol_docs_autosync_acquire_lock). The
# staleness check and the sync both run in the temporary worktree. Only tracked files that
# sw-docs.sh sync modified are staged; untracked files are never staged.
# Prints the branch name on stdout when a commit was made.
# Exit codes: 0 nothing to commit or committed; 1 error; 2 skipped (finding for the caller).
# Callers must check NO_GITHUB and dry-run first.
patrol_docs_autosync() {
    local repo_root="${1:-}"
    [[ -n "$repo_root" ]] || return 1
    [[ "${NO_GITHUB:-false}" != "true" ]] || return 0
    (
        # Subshell globals, not locals: bash 3.2 does not expand function locals in an EXIT trap.
        dp_root="$repo_root"
        wt=""
        drop_branch=0
        lock_dir=""
        status_path=""
        DP_SELF_PID=""
        trap 'patrol_docs_autosync_cleanup "$dp_root" "$wt" "$drop_branch" "$lock_dir" "$DP_SELF_PID" "$status_path"' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        cd "$dp_root" || exit 1

        local tmp_real common lock_try base_ref foreign reap_rc=0 entry code path _orig changed=0
        tmp_real=$(cd "${TMPDIR:-/tmp}" && pwd -P) || exit 1
        common=$(git rev-parse --git-common-dir) || exit 1
        case "$common" in /*) ;; *) common="$dp_root/$common" ;; esac

        # A read-only common dir cannot hold the lock. That is a configuration error, not a live run,
        # so it fails with rc=1 and says why instead of reporting another run.
        if [[ ! -w "$common" ]]; then
            daemon_log ERROR "Docs sync failed: git common dir ${common} is read-only, so the lock cannot be taken"
            exit 1
        fi

        patrol_docs_autosync_self_pid "$common" || exit 1

        lock_try="$common/shipwright-docs-sync.lock"
        if ! patrol_docs_autosync_acquire_lock "$lock_try"; then
            daemon_log WARN "Docs sync skipped: another run holds ${lock_try}"
            exit 2
        fi
        lock_dir="$lock_try"

        git fetch --quiet origin || exit 1

        base_ref=$(patrol_docs_autosync_base_ref "$dp_root") || {
            daemon_log WARN "Docs sync skipped: no origin/HEAD, origin/main or origin/master resolves"
            exit 2
        }

        patrol_docs_autosync_reap_leaked "$dp_root" "$tmp_real" || reap_rc=$?
        if [[ "$reap_rc" -ne 0 ]]; then
            daemon_log WARN "Docs sync skipped: ${PATROL_DOCS_SYNC_BRANCH} is held by a worktree this run does not own, or a live run"
            exit "$reap_rc"
        fi

        foreign=$(patrol_docs_autosync_foreign_commits "$dp_root" "$base_ref") || foreign="inconclusive"
        if [[ "$foreign" != "0" ]]; then
            daemon_log WARN "Docs sync skipped: ${PATROL_DOCS_SYNC_BRANCH} holds commits not made by patrol (or the check failed)"
            exit 2
        fi

        # The pid record and marker go in before worktree add, so any later kill leaves them behind.
        wt=$(mktemp -d "$tmp_real/sw-docs-sync.XXXXXX") || exit 1
        patrol_docs_autosync_write_atomic "$wt$PATROL_DOCS_SYNC_PIDFILE" "$DP_SELF_PID" || exit 1
        : > "$wt$PATROL_DOCS_SYNC_MARKER"
        git -c core.hooksPath=/dev/null worktree add --quiet -B "$PATROL_DOCS_SYNC_BRANCH" "$wt" "$base_ref" || exit 1
        drop_branch=1

        [[ -f "$wt/scripts/sw-docs.sh" ]] || exit 1

        # Nothing stale on the base: no branch is kept.
        if (cd "$wt" && bash scripts/sw-docs.sh check >/dev/null 2>&1); then
            exit 0
        fi
        (cd "$wt" && bash scripts/sw-docs.sh sync >/dev/null 2>&1) || exit 1

        # Status goes to a file the run owns. Its absence or a failed read is fatal, so the run can
        # never exit 0 without a commit after the status is gone.
        status_path="$common/shipwright-docs-sync.status.${DP_SELF_PID}"
        git -C "$wt" status --porcelain -z > "$status_path" || exit 1
        [[ -f "$status_path" ]] || exit 1
        exec 3< "$status_path" || exit 1

        # NUL-delimited so quoted or spaced paths survive. Renames carry the old path as a second
        # field. Untracked entries ("??") are never staged.
        while IFS= read -r -d '' -u 3 entry; do
            code="${entry:0:2}"
            path="${entry:3}"
            case "$code" in
                R*|C*) IFS= read -r -d '' -u 3 _orig || exit 1 ;;
            esac
            [[ "$code" != "??" ]] || continue
            git -C "$wt" add -- "$path" || exit 1
            changed=$((changed + 1))
        done
        exec 3<&-
        [[ "$changed" -gt 0 ]] || exit 0

        git -C "$wt" -c user.name="$PATROL_DOCS_SYNC_NAME" -c user.email="$PATROL_DOCS_SYNC_EMAIL" \
            -c core.hooksPath=/dev/null commit --quiet \
            -m "$PATROL_DOCS_SYNC_SUBJECT" -m "$PATROL_DOCS_SYNC_TRAILER" || exit 1
        drop_branch=0
        daemon_log INFO "Docs sync committed locally on ${PATROL_DOCS_SYNC_BRANCH} (${changed} file(s), not pushed)"
        echo "$PATROL_DOCS_SYNC_BRANCH"
    )
}

# ─── Proactive Patrol Mode ───────────────────────────────────────────────────

daemon_patrol() {
    local once=false
    local dry_run="$PATROL_DRY_RUN"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --once)    once=true; shift ;;
            --dry-run) dry_run=true; shift ;;
            *)         shift ;;
        esac
    done

    echo -e "${PURPLE}${BOLD}━━━ Codebase Patrol ━━━${RESET}"
    echo ""

    if [[ "$dry_run" == "true" ]]; then
        echo -e "  ${YELLOW}DRY RUN${RESET} — findings will be reported but no issues created"
        echo ""
    fi

    emit_event "patrol.started" "dry_run=$dry_run"

    local total_findings=0
    local issues_created=0

    # ── 1. Dependency Security Audit ──
    patrol_security_audit() {
        daemon_log INFO "Patrol: running dependency security audit"
        local findings=0

        # npm audit
        if [[ -f "package.json" ]] && command -v npm >/dev/null 2>&1; then
            local audit_json
            audit_json=$(npm audit --json 2>/dev/null || echo '{}')
            local audit_version
            audit_version=$(echo "$audit_json" | jq -r '.auditReportVersion // 1')

            local vuln_list
            if [[ "$audit_version" == "2" ]]; then
                # npm 7+ format: .vulnerabilities is an object keyed by package name
                vuln_list=$(echo "$audit_json" | jq -c '[.vulnerabilities | to_entries[] | .value | {name: .name, severity: .severity, url: (.via[0].url // "N/A"), title: (.via[0].title // .name)}]' 2>/dev/null || echo '[]')
            else
                # npm 6 format: .advisories is an object keyed by advisory ID
                vuln_list=$(echo "$audit_json" | jq -c '[.advisories | to_entries[] | .value | {name: .module_name, severity: .severity, url: .url, title: .title}]' 2>/dev/null || echo '[]')
            fi

            if [[ -n "$vuln_list" && "$vuln_list" != "[]" ]]; then
                while IFS= read -r vuln; do
                    local severity name advisory_url title
                    severity=$(echo "$vuln" | jq -r '.severity // "unknown"')
                    name=$(echo "$vuln" | jq -r '.name // "unknown"')
                    advisory_url=$(echo "$vuln" | jq -r '.url // ""')
                    title=$(echo "$vuln" | jq -r '.title // "vulnerability"')

                    # Only report critical/high
                    if [[ "$severity" != "critical" ]] && [[ "$severity" != "high" ]]; then
                        continue
                    fi

                    findings=$((findings + 1))
                    emit_event "patrol.finding" "check=security" "severity=$severity" "package=$name"

                    # Route to decision engine or create issue directly
                    if [[ "${DECISION_ENGINE_ENABLED:-false}" == "true" ]]; then
                        local _cat="security_patch"
                        [[ "$severity" == "critical" ]] && _cat="security_critical"
                        _patrol_emit_signal "sec-${name}" "security" "$_cat" \
                            "Security: ${title} in ${name}" \
                            "Fix ${severity} vulnerability in ${name}" \
                            "$([[ "$severity" == "critical" ]] && echo 80 || echo 50)" \
                            "0.95" "security:${name}:${title}"
                    elif [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
                        local existing
                        existing=$(gh issue list --label "$PATROL_LABEL" --label "security" \
                            --search "Security: $name" --json number -q 'length' 2>/dev/null || echo "0")
                        if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                            if patrol_issue_create \
                                --title "Security: ${title} in ${name}" \
                                --body "## Dependency Security Finding

| Field | Value |
|-------|-------|
| Package | \`${name}\` |
| Severity | **${severity}** |
| Advisory | ${advisory_url} |
| Found by | Shipwright patrol |
| Date | $(now_iso) |

Auto-detected by \`shipwright daemon patrol\`." \
                                --label "$(patrol_build_labels "security")" 2>>"${LOG_FILE:-/dev/null}"; then
                                issues_created=$((issues_created + 1))
                                emit_event "patrol.issue_created" "check=security" "package=$name"
                            else
                                emit_event "patrol.issue_refused" "check=security" "package=$name"
                            fi
                        fi
                    else
                        echo -e "    ${RED}●${RESET} ${BOLD}${severity}${RESET}: ${title} in ${CYAN}${name}${RESET}"
                    fi
                done < <(echo "$vuln_list" | jq -c '.[]' 2>/dev/null)
            fi
        fi

        # pip-audit
        if [[ -f "requirements.txt" ]] && command -v pip-audit >/dev/null 2>&1; then
            local pip_json
            pip_json=$(pip-audit --format=json 2>/dev/null || true)
            if [[ -n "$pip_json" ]]; then
                local vuln_count
                vuln_count=$(echo "$pip_json" | jq '[.dependencies[] | select(.vulns | length > 0)] | length' 2>/dev/null || echo "0")
                findings=$((findings + ${vuln_count:-0}))
            fi
        fi

        # cargo audit
        if [[ -f "Cargo.toml" ]] && command -v cargo-audit >/dev/null 2>&1; then
            local cargo_json
            cargo_json=$(cargo audit --json 2>/dev/null || true)
            if [[ -n "$cargo_json" ]]; then
                local vuln_count
                vuln_count=$(echo "$cargo_json" | jq '.vulnerabilities.found' 2>/dev/null || echo "0")
                findings=$((findings + ${vuln_count:-0}))
            fi
        fi

        # Enrich with GitHub security alerts
        if type gh_security_alerts >/dev/null 2>&1 && [[ "${NO_GITHUB:-false}" != "true" ]]; then
            if type _gh_detect_repo >/dev/null 2>&1; then
                _gh_detect_repo 2>/dev/null || true
            fi
            local gh_owner="${GH_OWNER:-}" gh_repo="${GH_REPO:-}"
            if [[ -n "$gh_owner" && -n "$gh_repo" ]]; then
                local gh_alerts
                gh_alerts=$(gh_security_alerts "$gh_owner" "$gh_repo" 2>/dev/null || echo "[]")
                local gh_alert_count
                gh_alert_count=$(echo "$gh_alerts" | jq 'length' 2>/dev/null || echo "0")
                if [[ "${gh_alert_count:-0}" -gt 0 ]]; then
                    daemon_log WARN "Patrol: $gh_alert_count GitHub security alert(s) found"
                    findings=$((findings + gh_alert_count))
                fi
            fi
        fi

        # Enrich with GitHub Dependabot alerts
        if type gh_dependabot_alerts >/dev/null 2>&1 && [[ "${NO_GITHUB:-false}" != "true" ]]; then
            local gh_owner="${GH_OWNER:-}" gh_repo="${GH_REPO:-}"
            if [[ -n "$gh_owner" && -n "$gh_repo" ]]; then
                local dep_alerts
                dep_alerts=$(gh_dependabot_alerts "$gh_owner" "$gh_repo" 2>/dev/null || echo "[]")
                local dep_alert_count
                dep_alert_count=$(echo "$dep_alerts" | jq 'length' 2>/dev/null || echo "0")
                if [[ "${dep_alert_count:-0}" -gt 0 ]]; then
                    daemon_log WARN "Patrol: $dep_alert_count Dependabot alert(s) found"
                    findings=$((findings + dep_alert_count))
                fi
            fi
        fi

        total_findings=$((total_findings + findings))
        if [[ "$findings" -gt 0 ]]; then
            daemon_log INFO "Patrol: found ${findings} security vulnerability(ies)"
        else
            daemon_log INFO "Patrol: no security vulnerabilities found"
        fi
    }

    # ── 2. Stale Dependency Check ──
    patrol_stale_dependencies() {
        daemon_log INFO "Patrol: checking for stale dependencies"
        local findings=0

        if [[ -f "package.json" ]] && command -v npm >/dev/null 2>&1; then
            local outdated_json
            outdated_json=$(npm outdated --json 2>/dev/null || true)
            if [[ -n "$outdated_json" ]] && [[ "$outdated_json" != "{}" ]]; then
                local stale_packages=""
                while IFS= read -r pkg; do
                    local name current latest current_major latest_major
                    name=$(echo "$pkg" | jq -r '.key')
                    current=$(echo "$pkg" | jq -r '.value.current // "0.0.0"')
                    latest=$(echo "$pkg" | jq -r '.value.latest // "0.0.0"')
                    current_major="${current%%.*}"
                    latest_major="${latest%%.*}"

                    # Only flag if > 2 major versions behind
                    if [[ "$latest_major" =~ ^[0-9]+$ ]] && [[ "$current_major" =~ ^[0-9]+$ ]]; then
                        local diff=$((latest_major - current_major))
                        if [[ "$diff" -ge 2 ]]; then
                            findings=$((findings + 1))
                            stale_packages="${stale_packages}\n- \`${name}\`: ${current} → ${latest} (${diff} major versions behind)"
                            emit_event "patrol.finding" "check=stale_dependency" "package=$name" "current=$current" "latest=$latest"

                            if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                                echo -e "    ${YELLOW}●${RESET} ${CYAN}${name}${RESET}: ${current} → ${latest} (${diff} major versions behind)"
                            fi
                        fi
                    fi
                done < <(echo "$outdated_json" | jq -c 'to_entries[]' 2>/dev/null)

                # Route to decision engine or create issue
                if [[ "$findings" -gt 0 ]] && [[ "${DECISION_ENGINE_ENABLED:-false}" == "true" ]]; then
                    _patrol_emit_signal "deps-stale-${findings}" "deps" "deps_major" \
                        "Update ${findings} stale dependencies" \
                        "Packages 2+ major versions behind" \
                        45 "0.90" "deps:stale:${findings}"
                elif [[ "$findings" -gt 0 ]] && [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
                    local existing
                    existing=$(gh issue list --label "$PATROL_LABEL" --label "dependencies" \
                        --search "Stale dependencies" --json number -q 'length' 2>/dev/null || echo "0")
                    if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                        if patrol_issue_create \
                            --title "Update ${findings} stale dependencies" \
                            --body "## Stale Dependencies

The following packages are 2+ major versions behind:
$(echo -e "$stale_packages")

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                            --label "$(patrol_build_labels "dependencies")" 2>>"${LOG_FILE:-/dev/null}"; then
                            issues_created=$((issues_created + 1))
                            emit_event "patrol.issue_created" "check=stale_dependency" "count=$findings"
                        else
                            emit_event "patrol.issue_refused" "check=stale_dependency" "count=$findings"
                        fi
                    fi
                fi
            fi
        fi

        total_findings=$((total_findings + findings))
        daemon_log INFO "Patrol: found ${findings} stale dependency(ies)"
    }

    # ── 3. Dead Code Detection ──
    patrol_dead_code() {
        daemon_log INFO "Patrol: scanning for dead code"
        local findings=0
        local dead_files=""

        # For JS/TS projects: find exported files not imported anywhere
        if [[ -f "package.json" ]] || [[ -f "tsconfig.json" ]]; then
            local src_dirs=("src" "lib" "app")
            for dir in "${src_dirs[@]}"; do
                [[ -d "$dir" ]] || continue
                while IFS= read -r file; do
                    local basename_no_ext
                    basename_no_ext=$(basename "$file" | sed 's/\.\(ts\|js\|tsx\|jsx\)$//')
                    # Skip index files and test files
                    [[ "$basename_no_ext" == "index" ]] && continue
                    [[ "$basename_no_ext" =~ \.(test|spec)$ ]] && continue

                    # Check if this file is imported anywhere
                    local import_count
                    import_count=$(grep -rlE "(from|require).*['\"].*${basename_no_ext}['\"]" \
                        --include="*.ts" --include="*.js" --include="*.tsx" --include="*.jsx" \
                        . 2>/dev/null | grep -cv "$file" || true)
                    import_count=${import_count:-0}

                    if [[ "$import_count" -eq 0 ]]; then
                        findings=$((findings + 1))
                        dead_files="${dead_files}\n- \`${file}\`"
                        if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                            echo -e "    ${DIM}●${RESET} ${file} ${DIM}(not imported)${RESET}"
                        fi
                    fi
                done < <(find "$dir" -type f \( -name "*.ts" -o -name "*.js" -o -name "*.tsx" -o -name "*.jsx" \) \
                    ! -name "*.test.*" ! -name "*.spec.*" ! -name "*.d.ts" 2>/dev/null)
            done
        fi

        if [[ "$findings" -gt 0 ]] && [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "tech-debt" \
                --search "Dead code candidates" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "Dead code candidates (${findings} files)" \
                    --body "## Dead Code Detection

These files appear to have no importers — they may be unused:
$(echo -e "$dead_files")

> **Note:** Some files may be entry points or dynamically loaded. Verify before removing.

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "tech-debt")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=dead_code" "count=$findings"
                else
                    emit_event "patrol.issue_refused" "check=dead_code" "count=$findings"
                fi
            fi
        fi

        total_findings=$((total_findings + findings))
        daemon_log INFO "Patrol: found ${findings} dead code candidate(s)"
    }

    # ── 4. Test Coverage Gaps ──
    patrol_coverage_gaps() {
        daemon_log INFO "Patrol: checking test coverage gaps"
        local findings=0
        local low_cov_files=""

        # Look for coverage reports from last pipeline run
        local coverage_file=""
        for candidate in \
            ".claude/pipeline-artifacts/coverage/coverage-summary.json" \
            "coverage/coverage-summary.json" \
            ".coverage/coverage-summary.json"; do
            if [[ -f "$candidate" ]]; then
                coverage_file="$candidate"
                break
            fi
        done

        if [[ -z "$coverage_file" ]]; then
            daemon_log INFO "Patrol: no coverage report found — skipping"
            return
        fi

        while IFS= read -r entry; do
            local file_path line_pct
            file_path=$(echo "$entry" | jq -r '.key')
            line_pct=$(echo "$entry" | jq -r '.value.lines.pct // 100')

            # Skip total and well-covered files
            [[ "$file_path" == "total" ]] && continue
            if awk "BEGIN{exit !($line_pct >= 50)}" 2>/dev/null; then continue; fi

            findings=$((findings + 1))
            low_cov_files="${low_cov_files}\n- \`${file_path}\`: ${line_pct}% line coverage"

            if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                echo -e "    ${YELLOW}●${RESET} ${file_path}: ${line_pct}% coverage"
            fi
        done < <(jq -c 'to_entries[]' "$coverage_file" 2>/dev/null)

        if [[ "$findings" -gt 0 ]] && [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "testing" \
                --search "Test coverage gaps" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "Improve test coverage for ${findings} file(s)" \
                    --body "## Test Coverage Gaps

These files have < 50% line coverage:
$(echo -e "$low_cov_files")

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "testing")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=coverage" "count=$findings"
                else
                    emit_event "patrol.issue_refused" "check=coverage" "count=$findings"
                fi
            fi
        fi

        total_findings=$((total_findings + findings))
        daemon_log INFO "Patrol: found ${findings} low-coverage file(s)"
    }

    # ── 5. Documentation Staleness ──
    patrol_doc_staleness() {
        daemon_log INFO "Patrol: checking documentation staleness"
        local findings=0
        local stale_docs=""

        # Check if README is older than recent source changes
        if [[ -f "README.md" ]]; then
            local readme_epoch src_epoch
            readme_epoch=$(git log -1 --format=%ct -- README.md 2>/dev/null || echo "0")
            src_epoch=$(git log -1 --format=%ct -- "*.ts" "*.js" "*.py" "*.go" "*.rs" "*.sh" 2>/dev/null || echo "0")

            if [[ "$src_epoch" -gt 0 ]] && [[ "$readme_epoch" -gt 0 ]]; then
                local drift=$((src_epoch - readme_epoch))
                # Flag if README is > 30 days behind source
                if [[ "$drift" -gt 2592000 ]]; then
                    findings=$((findings + 1))
                    local days_behind=$((drift / 86400))
                    stale_docs="${stale_docs}\n- \`README.md\`: ${days_behind} days behind source code"
                    if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                        echo -e "    ${YELLOW}●${RESET} README.md is ${days_behind} days behind source code"
                    fi
                fi
            fi
        fi

        # Check if CHANGELOG is behind latest tag
        if [[ -f "CHANGELOG.md" ]]; then
            local latest_tag changelog_epoch tag_epoch
            latest_tag=$(git describe --tags --abbrev=0 2>/dev/null || true)
            if [[ -n "$latest_tag" ]]; then
                changelog_epoch=$(git log -1 --format=%ct -- CHANGELOG.md 2>/dev/null || echo "0")
                tag_epoch=$(git log -1 --format=%ct "$latest_tag" 2>/dev/null || echo "0")
                if [[ "$tag_epoch" -gt "$changelog_epoch" ]] && [[ "$changelog_epoch" -gt 0 ]]; then
                    findings=$((findings + 1))
                    stale_docs="${stale_docs}\n- \`CHANGELOG.md\`: not updated since tag \`${latest_tag}\`"
                    if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                        echo -e "    ${YELLOW}●${RESET} CHANGELOG.md not updated since ${latest_tag}"
                    fi
                fi
            fi
        fi

        # Check conventions-file staleness (same pattern as README)
        local claudemd_file="" _conv_file
        # Repo conventions: .claude/CLAUDE.md, then CLAUDE.md, then AGENTS.md (skip @-import-only stubs)
        for _conv_file in ".claude/CLAUDE.md" "CLAUDE.md" "AGENTS.md"; do
            if [[ -f "$_conv_file" ]] && grep -qvE '^[[:space:]]*(@[^[:space:]]+)?[[:space:]]*$' "$_conv_file" 2>/dev/null; then
                claudemd_file="$_conv_file"
                break
            fi
        done
        if [[ -n "$claudemd_file" ]]; then
            local claudemd_epoch claudemd_src_epoch
            claudemd_src_epoch=$(git log -1 --format=%ct -- "*.ts" "*.js" "*.py" "*.go" "*.rs" "*.sh" 2>/dev/null || echo "0")
            claudemd_epoch=$(git log -1 --format=%ct -- "$claudemd_file" 2>/dev/null || echo "0")
            if [[ "$claudemd_src_epoch" -gt 0 ]] && [[ "$claudemd_epoch" -gt 0 ]]; then
                local claude_drift=$((claudemd_src_epoch - claudemd_epoch))
                if [[ "$claude_drift" -gt 2592000 ]]; then
                    findings=$((findings + 1))
                    local claude_days_behind=$((claude_drift / 86400))
                    stale_docs="${stale_docs}\n- \`${claudemd_file}\`: ${claude_days_behind} days behind source code"
                    if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                        echo -e "    ${YELLOW}●${RESET} ${claudemd_file} is ${claude_days_behind} days behind source code"
                    fi
                fi
            fi
        fi

        # Check AUTO section freshness (if sw-docs.sh available)
        if [[ -x "$SCRIPT_DIR/sw-docs.sh" ]]; then
            local docs_stale=false
            bash "$SCRIPT_DIR/sw-docs.sh" check >/dev/null 2>&1 || docs_stale=true
            if [[ "$docs_stale" == "true" ]]; then
                findings=$((findings + 1))
                stale_docs="${stale_docs}\n- AUTO sections: some documentation sections are stale"
                if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                    echo -e "    ${YELLOW}●${RESET} AUTO documentation sections are stale"
                fi
                # Auto-sync if not dry run
                if [[ "$dry_run" != "true" ]] && [[ "$NO_GITHUB" != "true" ]]; then
                    local docs_repo_root docs_script_root docs_sync_branch="" docs_rc=0
                    docs_repo_root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
                    docs_script_root=$(git -C "${SCRIPT_DIR:-.}" rev-parse --show-toplevel 2>/dev/null || echo "")
                    # The staleness check above reads the repo that holds SCRIPT_DIR. Sync only
                    # when that is the daemon's cwd repo, so check and sync describe the same tree.
                    if [[ "$docs_script_root" != "$docs_repo_root" ]]; then
                        daemon_log WARN "Docs sync skipped: sw-docs.sh lives in ${docs_script_root:-an unknown repo}, not ${docs_repo_root}"
                    else
                        daemon_log INFO "Auto-syncing stale documentation on ${PATROL_DOCS_SYNC_BRANCH}"
                        docs_sync_branch=$(patrol_docs_autosync "$docs_repo_root") || docs_rc=$?
                        if [[ "$docs_rc" -eq 0 ]]; then
                            if [[ -n "$docs_sync_branch" ]]; then
                                stale_docs="${stale_docs}\n- Synced AUTO sections committed to local branch \`${docs_sync_branch}\` (not pushed)"
                            fi
                        elif [[ "$docs_rc" -eq 2 ]]; then
                            stale_docs="${stale_docs}\n- AUTO sections are stale; automatic sync was skipped (see daemon log: \`${PATROL_DOCS_SYNC_BRANCH}\` is busy, held, or has commits not made by patrol)"
                        else
                            daemon_log WARN "Docs auto-sync failed; checked-out branch left untouched"
                        fi
                    fi
                fi
            fi
        fi

        if [[ "$findings" -gt 0 ]] && [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "documentation" \
                --search "Stale documentation" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "Stale documentation detected" \
                    --body "## Documentation Staleness

The following docs may need updating:
$(echo -e "$stale_docs")

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "documentation")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=documentation" "count=$findings"
                else
                    emit_event "patrol.issue_refused" "check=documentation" "count=$findings"
                fi
            fi
        fi

        total_findings=$((total_findings + findings))
        daemon_log INFO "Patrol: found ${findings} stale documentation item(s)"
    }

    # ── 6. Performance Baseline ──
    patrol_performance_baseline() {
        daemon_log INFO "Patrol: checking performance baseline"

        # Look for test timing in recent pipeline events
        if [[ ! -f "$EVENTS_FILE" ]]; then
            daemon_log INFO "Patrol: no events file — skipping performance check"
            return
        fi

        local baseline_file="$DAEMON_DIR/patrol-perf-baseline.json"
        local recent_test_dur
        recent_test_dur=$(tail -500 "$EVENTS_FILE" | \
            jq -s '[.[] | select(.type == "stage.completed" and .stage == "test") | .duration_s] | if length > 0 then .[-1] else null end' \
            2>/dev/null || echo "null")

        if [[ "$recent_test_dur" == "null" ]] || [[ -z "$recent_test_dur" ]]; then
            daemon_log INFO "Patrol: no recent test duration found — skipping"
            return
        fi

        if [[ -f "$baseline_file" ]]; then
            local baseline_dur
            baseline_dur=$(jq -r '.test_duration_s // 0' "$baseline_file" 2>/dev/null || echo "0")
            if [[ "$baseline_dur" -gt 0 ]]; then
                local threshold=$(( baseline_dur * 130 / 100 ))  # 30% slower
                if [[ "$recent_test_dur" -gt "$threshold" ]]; then
                    total_findings=$((total_findings + 1))
                    local pct_slower=$(( (recent_test_dur - baseline_dur) * 100 / baseline_dur ))
                    emit_event "patrol.finding" "check=performance" "baseline=${baseline_dur}s" "current=${recent_test_dur}s" "regression=${pct_slower}%"

                    if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                        echo -e "    ${RED}●${RESET} Test suite ${pct_slower}% slower than baseline (${baseline_dur}s → ${recent_test_dur}s)"
                    elif [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                        local existing
                        existing=$(gh issue list --label "$PATROL_LABEL" --label "performance" \
                            --search "Test suite performance regression" --json number -q 'length' 2>/dev/null || echo "0")
                        if [[ "${existing:-0}" -eq 0 ]]; then
                            if patrol_issue_create \
                                --title "Test suite performance regression (${pct_slower}% slower)" \
                                --body "## Performance Regression

| Metric | Value |
|--------|-------|
| Baseline | ${baseline_dur}s |
| Current | ${recent_test_dur}s |
| Regression | ${pct_slower}% |

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                                --label "$(patrol_build_labels "performance")" 2>>"${LOG_FILE:-/dev/null}"; then
                                issues_created=$((issues_created + 1))
                                emit_event "patrol.issue_created" "check=performance"
                            else
                                emit_event "patrol.issue_refused" "check=performance"
                            fi
                        fi
                    fi

                    daemon_log WARN "Patrol: test suite ${pct_slower}% slower than baseline"
                    return
                fi
            fi
        fi

        # Save/update baseline
        jq -n --argjson dur "$recent_test_dur" --arg ts "$(now_iso)" \
            '{test_duration_s: $dur, updated_at: $ts}' > "$baseline_file"
        daemon_log INFO "Patrol: performance baseline updated (${recent_test_dur}s)"
    }

    # ── 7. Recurring Failure Patterns ──
    patrol_recurring_failures() {
        if [[ "$PATROL_FAILURES_THRESHOLD" -le 0 ]]; then return; fi
        daemon_log INFO "Patrol: checking recurring failure patterns"
        local findings=0

        # Source memory functions if available
        local memory_script="$SCRIPT_DIR/sw-memory.sh"
        if [[ ! -f "$memory_script" ]]; then
            daemon_log INFO "Patrol: memory script not found — skipping recurring failures"
            return
        fi

        # Get actionable failures from memory
        # Note: sw-memory.sh runs its CLI router on source, so we must redirect
        # the source's stdout to /dev/null and only capture the function's output
        local failures_json
        failures_json=$(
            (
                source "$memory_script" > /dev/null 2>&1 || true
                if command -v memory_get_actionable_failures >/dev/null 2>&1; then
                    memory_get_actionable_failures "$PATROL_FAILURES_THRESHOLD"
                else
                    echo "[]"
                fi
            )
        )

        local count
        count=$(echo "$failures_json" | jq 'length' 2>/dev/null || echo "0")
        if [[ "${count:-0}" -eq 0 ]]; then
            daemon_log INFO "Patrol: no recurring failures above threshold ($PATROL_FAILURES_THRESHOLD)"
            return
        fi

        while IFS= read -r failure; do
            local pattern stage seen_count last_seen root_cause
            pattern=$(echo "$failure" | jq -r '.pattern // "unknown"')
            stage=$(echo "$failure" | jq -r '.stage // "unknown"')
            seen_count=$(echo "$failure" | jq -r '.seen_count // 0')
            last_seen=$(echo "$failure" | jq -r '.last_seen // "unknown"')
            root_cause=$(echo "$failure" | jq -r '.root_cause // "Not yet identified"')

            # Truncate pattern for title (first 60 chars)
            local short_pattern
            short_pattern=$(echo "$pattern" | cut -c1-60)

            findings=$((findings + 1))
            emit_event "patrol.finding" "check=recurring_failure" "pattern=$short_pattern" "seen_count=$seen_count"

            if [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
                # Deduplicate
                local existing
                existing=$(gh issue list --label "$PATROL_LABEL" --label "recurring-failure" \
                    --search "Fix recurring: ${short_pattern}" --json number -q 'length' 2>/dev/null || echo "0")
                if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                    if patrol_issue_create \
                        --title "Fix recurring: ${short_pattern}" \
                        --body "## Recurring Failure Pattern

| Field | Value |
|-------|-------|
| Stage | \`${stage}\` |
| Pattern | \`${pattern}\` |
| Seen count | **${seen_count}** |
| Last seen | ${last_seen} |
| Root cause | ${root_cause} |
| Found by | Shipwright patrol |
| Date | $(now_iso) |

### Suggested Actions
- Investigate the root cause in the \`${stage}\` stage
- Check if recent changes introduced the failure
- Add a targeted test to prevent regression

Auto-detected by \`shipwright daemon patrol\`." \
                        --label "$(patrol_build_labels "recurring-failure")" 2>>"${LOG_FILE:-/dev/null}"; then
                        issues_created=$((issues_created + 1))
                        emit_event "patrol.issue_created" "check=recurring_failure" "pattern=$short_pattern"
                    else
                        emit_event "patrol.issue_refused" "check=recurring_failure" "pattern=$short_pattern"
                    fi
                fi
            else
                echo -e "    ${RED}●${RESET} ${BOLD}recurring${RESET}: ${short_pattern} (${seen_count}x in ${CYAN}${stage}${RESET})"
            fi
        done < <(echo "$failures_json" | jq -c '.[]' 2>/dev/null)

        total_findings=$((total_findings + findings))
        daemon_log INFO "Patrol: found ${findings} recurring failure pattern(s)"
    }

    # ── 8. DORA Metric Degradation ──
    patrol_dora_degradation() {
        if [[ "$PATROL_DORA_ENABLED" != "true" ]]; then return; fi
        daemon_log INFO "Patrol: checking DORA metric degradation"

        if [[ ! -f "$EVENTS_FILE" ]]; then
            daemon_log INFO "Patrol: no events file — skipping DORA check"
            return
        fi

        local now_e
        now_e=$(now_epoch)

        # Current 7-day window
        local current_start=$((now_e - 604800))
        # Previous 7-day window
        local prev_start=$((now_e - 1209600))
        local prev_end=$current_start

        # Get events for both windows
        local current_events prev_events
        current_events=$(jq -s --argjson start "$current_start" \
            '[.[] | select(.ts_epoch >= $start)]' "$EVENTS_FILE" 2>/dev/null || echo "[]")
        prev_events=$(jq -s --argjson start "$prev_start" --argjson end "$prev_end" \
            '[.[] | select(.ts_epoch >= $start and .ts_epoch < $end)]' "$EVENTS_FILE" 2>/dev/null || echo "[]")

        # Helper: calculate DORA metrics from an event set
        calc_dora() {
            local events="$1"
            local total successes failures
            total=$(echo "$events" | jq '[.[] | select(.type == "pipeline.completed")] | length' 2>/dev/null || echo "0")
            successes=$(echo "$events" | jq '[.[] | select(.type == "pipeline.completed" and .result == "success")] | length' 2>/dev/null || echo "0")
            failures=$(echo "$events" | jq '[.[] | select(.type == "pipeline.completed" and .result == "failure")] | length' 2>/dev/null || echo "0")

            local deploy_freq="0"
            [[ "$total" -gt 0 ]] && deploy_freq=$(echo "$successes 7" | awk '{printf "%.1f", $1 / ($2 / 7)}')

            local cfr="0"
            [[ "$total" -gt 0 ]] && cfr=$(echo "$failures $total" | awk '{printf "%.1f", ($1 / $2) * 100}')

            local cycle_time="0"
            cycle_time=$(echo "$events" | jq '[.[] | select(.type == "pipeline.completed" and .result == "success") | .duration_s] | sort | if length > 0 then .[length/2 | floor] else 0 end' 2>/dev/null || echo "0")

            echo "{\"deploy_freq\":$deploy_freq,\"cfr\":$cfr,\"cycle_time\":$cycle_time,\"total\":$total}"
        }

        local current_metrics prev_metrics
        current_metrics=$(calc_dora "$current_events")
        prev_metrics=$(calc_dora "$prev_events")

        local prev_total
        prev_total=$(echo "$prev_metrics" | jq '.total' 2>/dev/null || echo "0")
        local current_total
        current_total=$(echo "$current_metrics" | jq '.total' 2>/dev/null || echo "0")

        # Need data in both windows to compare
        if [[ "${prev_total:-0}" -lt 3 ]] || [[ "${current_total:-0}" -lt 3 ]]; then
            daemon_log INFO "Patrol: insufficient data for DORA comparison (prev=$prev_total, current=$current_total)"
            return
        fi

        # Grade each metric using dora_grade (defined in daemon_metrics, redefined here inline)
        local_dora_grade() {
            local metric="$1" value="$2"
            case "$metric" in
                deploy_freq)
                    if awk "BEGIN{exit !($value >= 7)}" 2>/dev/null; then echo "Elite"; return; fi
                    if awk "BEGIN{exit !($value >= 1)}" 2>/dev/null; then echo "High"; return; fi
                    if awk "BEGIN{exit !($value >= 0.25)}" 2>/dev/null; then echo "Medium"; return; fi
                    echo "Low" ;;
                cfr)
                    if awk "BEGIN{exit !($value < 5)}" 2>/dev/null; then echo "Elite"; return; fi
                    if awk "BEGIN{exit !($value < 10)}" 2>/dev/null; then echo "High"; return; fi
                    if awk "BEGIN{exit !($value < 15)}" 2>/dev/null; then echo "Medium"; return; fi
                    echo "Low" ;;
                cycle_time)
                    [[ "$value" -lt 3600 ]] && echo "Elite" && return
                    [[ "$value" -lt 86400 ]] && echo "High" && return
                    [[ "$value" -lt 604800 ]] && echo "Medium" && return
                    echo "Low" ;;
            esac
        }

        grade_rank() {
            case "$1" in
                Elite) echo 4 ;; High) echo 3 ;; Medium) echo 2 ;; Low) echo 1 ;; *) echo 0 ;;
            esac
        }

        local degraded_metrics=""
        local degradation_details=""

        # Check deploy frequency
        local prev_df curr_df
        prev_df=$(echo "$prev_metrics" | jq -r '.deploy_freq')
        curr_df=$(echo "$current_metrics" | jq -r '.deploy_freq')
        local prev_df_grade curr_df_grade
        prev_df_grade=$(local_dora_grade deploy_freq "$prev_df")
        curr_df_grade=$(local_dora_grade deploy_freq "$curr_df")
        if [[ "$(grade_rank "$curr_df_grade")" -lt "$(grade_rank "$prev_df_grade")" ]]; then
            degraded_metrics="${degraded_metrics}deploy_freq "
            degradation_details="${degradation_details}\n| Deploy Frequency | ${prev_df_grade} (${prev_df}/wk) | ${curr_df_grade} (${curr_df}/wk) | Check for blocked PRs, increase automation |"
        fi

        # Check CFR
        local prev_cfr curr_cfr
        prev_cfr=$(echo "$prev_metrics" | jq -r '.cfr')
        curr_cfr=$(echo "$current_metrics" | jq -r '.cfr')
        local prev_cfr_grade curr_cfr_grade
        prev_cfr_grade=$(local_dora_grade cfr "$prev_cfr")
        curr_cfr_grade=$(local_dora_grade cfr "$curr_cfr")
        if [[ "$(grade_rank "$curr_cfr_grade")" -lt "$(grade_rank "$prev_cfr_grade")" ]]; then
            degraded_metrics="${degraded_metrics}cfr "
            degradation_details="${degradation_details}\n| Change Failure Rate | ${prev_cfr_grade} (${prev_cfr}%) | ${curr_cfr_grade} (${curr_cfr}%) | Investigate recent failures, improve test coverage |"
        fi

        # Check Cycle Time
        local prev_ct curr_ct
        prev_ct=$(echo "$prev_metrics" | jq -r '.cycle_time')
        curr_ct=$(echo "$current_metrics" | jq -r '.cycle_time')
        local prev_ct_grade curr_ct_grade
        prev_ct_grade=$(local_dora_grade cycle_time "$prev_ct")
        curr_ct_grade=$(local_dora_grade cycle_time "$curr_ct")
        if [[ "$(grade_rank "$curr_ct_grade")" -lt "$(grade_rank "$prev_ct_grade")" ]]; then
            degraded_metrics="${degraded_metrics}cycle_time "
            degradation_details="${degradation_details}\n| Cycle Time | ${prev_ct_grade} (${prev_ct}s) | ${curr_ct_grade} (${curr_ct}s) | Profile slow stages, check for new slow tests |"
        fi

        if [[ -z "$degraded_metrics" ]]; then
            daemon_log INFO "Patrol: no DORA degradation detected"
            return
        fi

        local findings=0
        findings=1
        total_findings=$((total_findings + findings))
        emit_event "patrol.finding" "check=dora_regression" "metrics=$degraded_metrics"

        if [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local trimmed
            trimmed=$(echo "$degraded_metrics" | sed 's/ *$//' | tr ' ' ',')
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "dora-regression" \
                --search "DORA regression" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "DORA regression: ${trimmed}" \
                    --body "## DORA Metric Degradation

| Metric | Previous (7d) | Current (7d) | Suggested Action |
|--------|---------------|--------------|------------------|$(echo -e "$degradation_details")

> Compared: previous 7-day window vs current 7-day window.

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "dora-regression")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=dora_regression" "metrics=$trimmed"
                else
                    emit_event "patrol.issue_refused" "check=dora_regression" "metrics=$trimmed"
                fi
            fi
        else
            local trimmed
            trimmed=$(echo "$degraded_metrics" | sed 's/ *$//')
            echo -e "    ${RED}●${RESET} ${BOLD}DORA regression${RESET}: ${trimmed}"
        fi

        daemon_log INFO "Patrol: DORA degradation detected in: ${degraded_metrics}"
    }

    # ── 9. Untested Scripts ──
    patrol_untested_scripts() {
        if [[ "$PATROL_UNTESTED_ENABLED" != "true" ]]; then return; fi
        daemon_log INFO "Patrol: checking for untested scripts"
        local findings=0
        local untested_list=""

        local scripts_dir="$SCRIPT_DIR"
        if [[ ! -d "$scripts_dir" ]]; then
            daemon_log INFO "Patrol: scripts directory not found — skipping"
            return
        fi

        # Collect untested scripts with usage counts
        local untested_entries=""
        while IFS= read -r script; do
            local basename
            basename=$(basename "$script")
            # Skip test scripts themselves
            [[ "$basename" == *-test.sh ]] && continue
            # Skip the main CLI router
            [[ "$basename" == "sw" ]] && continue

            # Extract the name part (sw-NAME.sh -> NAME)
            local name
            name=$(echo "$basename" | sed 's/^sw-//' | sed 's/\.sh$//')

            # Check if a test file exists
            if [[ ! -f "$scripts_dir/sw-${name}-test.sh" ]]; then
                # Count usage across other scripts
                local usage_count
                usage_count=$(grep -rl "sw-${name}" "$scripts_dir"/sw-*.sh 2>/dev/null | grep -cv "$basename" 2>/dev/null || true)
                usage_count=${usage_count:-0}

                local line_count
                line_count=$(wc -l < "$script" 2>/dev/null | tr -d ' ' || true)
                line_count="${line_count:-0}"

                untested_entries="${untested_entries}${usage_count}|${basename}|${line_count}\n"
                findings=$((findings + 1))
            fi
        done < <(find "$scripts_dir" -maxdepth 1 -name "sw-*.sh" -type f 2>/dev/null | sort)

        if [[ "$findings" -eq 0 ]]; then
            daemon_log INFO "Patrol: all scripts have test files"
            return
        fi

        # Sort by usage count descending
        local sorted_entries
        sorted_entries=$(echo -e "$untested_entries" | sort -t'|' -k1 -rn | head -10)

        while IFS='|' read -r usage_count basename line_count; do
            [[ -z "$basename" ]] && continue
            untested_list="${untested_list}\n- \`${basename}\` (${line_count} lines, referenced by ${usage_count} scripts)"
            emit_event "patrol.finding" "check=untested_script" "script=$basename" "lines=$line_count" "usage=$usage_count"

            if [[ "$dry_run" == "true" ]] || [[ "$NO_GITHUB" == "true" ]]; then
                echo -e "    ${YELLOW}●${RESET} ${CYAN}${basename}${RESET} (${line_count} lines, ${usage_count} refs)"
            fi
        done <<< "$sorted_entries"

        total_findings=$((total_findings + findings))

        if [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "test-coverage" \
                --search "Add tests for untested scripts" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "Add tests for ${findings} untested script(s)" \
                    --body "## Untested Scripts

The following scripts have no corresponding test file (\`sw-*-test.sh\`):
$(echo -e "$untested_list")

### How to Add Tests
Each test file should follow the pattern in existing test scripts (e.g., \`sw-daemon-test.sh\`):
- Mock environment with TEMP_DIR
- PASS/FAIL counters
- \`run_test\` harness
- Register in \`package.json\` test script

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "test-coverage")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=untested_scripts" "count=$findings"
                else
                    emit_event "patrol.issue_refused" "check=untested_scripts" "count=$findings"
                fi
            fi
        fi

        daemon_log INFO "Patrol: found ${findings} untested script(s)"
    }

    # ── 10. Retry Exhaustion Patterns ──
    patrol_retry_exhaustion() {
        if [[ "$PATROL_RETRY_ENABLED" != "true" ]]; then return; fi
        daemon_log INFO "Patrol: checking retry exhaustion patterns"
        local findings=0

        if [[ ! -f "$EVENTS_FILE" ]]; then
            daemon_log INFO "Patrol: no events file — skipping retry check"
            return
        fi

        local seven_days_ago
        seven_days_ago=$(($(now_epoch) - 604800))

        # Find retry_exhausted events in last 7 days
        local exhausted_events
        exhausted_events=$(jq -s --argjson since "$seven_days_ago" \
            '[.[] | select(.type == "daemon.retry_exhausted" and (.ts_epoch // 0) >= $since)]' \
            "$EVENTS_FILE" 2>/dev/null || echo "[]")

        local exhausted_count
        exhausted_count=$(echo "$exhausted_events" | jq 'length' 2>/dev/null || echo "0")

        if [[ "${exhausted_count:-0}" -lt "$PATROL_RETRY_THRESHOLD" ]]; then
            daemon_log INFO "Patrol: retry exhaustions ($exhausted_count) below threshold ($PATROL_RETRY_THRESHOLD)"
            return
        fi

        findings=1
        total_findings=$((total_findings + findings))

        # Get unique issue patterns
        local issue_list
        issue_list=$(echo "$exhausted_events" | jq -r '[.[] | .issue // "unknown"] | unique | join(", ")' 2>/dev/null || echo "unknown")

        local first_ts last_ts
        first_ts=$(echo "$exhausted_events" | jq -r '[.[] | .ts] | sort | first // "unknown"' 2>/dev/null || echo "unknown")
        last_ts=$(echo "$exhausted_events" | jq -r '[.[] | .ts] | sort | last // "unknown"' 2>/dev/null || echo "unknown")

        emit_event "patrol.finding" "check=retry_exhaustion" "count=$exhausted_count" "issues=$issue_list"

        if [[ "$NO_GITHUB" != "true" ]] && [[ "$dry_run" != "true" ]]; then
            local existing
            existing=$(gh issue list --label "$PATROL_LABEL" --label "reliability" \
                --search "Retry exhaustion pattern" --json number -q 'length' 2>/dev/null || echo "0")
            if [[ "${existing:-0}" -eq 0 ]] && [[ "$issues_created" -lt "$PATROL_MAX_ISSUES" ]]; then
                if patrol_issue_create \
                    --title "Retry exhaustion pattern (${exhausted_count} in 7 days)" \
                    --body "## Retry Exhaustion Pattern

| Field | Value |
|-------|-------|
| Exhaustions (7d) | **${exhausted_count}** |
| Threshold | ${PATROL_RETRY_THRESHOLD} |
| Affected issues | ${issue_list} |
| First occurrence | ${first_ts} |
| Latest occurrence | ${last_ts} |

### Investigation Steps
1. Check the affected issues for common patterns
2. Review pipeline logs for root cause
3. Consider if max_retries needs adjustment
4. Investigate if an external dependency is flaky

Auto-detected by \`shipwright daemon patrol\` on $(now_iso)." \
                    --label "$(patrol_build_labels "reliability")" 2>>"${LOG_FILE:-/dev/null}"; then
                    issues_created=$((issues_created + 1))
                    emit_event "patrol.issue_created" "check=retry_exhaustion" "count=$exhausted_count"
                else
                    emit_event "patrol.issue_refused" "check=retry_exhaustion" "count=$exhausted_count"
                fi
            fi
        else
            echo -e "    ${RED}●${RESET} ${BOLD}retry exhaustion${RESET}: ${exhausted_count} exhaustions in 7 days (issues: ${issue_list})"
        fi

        daemon_log INFO "Patrol: found retry exhaustion pattern (${exhausted_count} in 7 days)"
    }

    # ── Stage 1: Run all grep-based patrol checks (fast pre-filter) ──
    local patrol_findings_summary=""
    local pre_check_findings=0

    echo -e "  ${BOLD}Security Audit${RESET}"
    pre_check_findings=$total_findings
    patrol_security_audit
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}security: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Stale Dependencies${RESET}"
    pre_check_findings=$total_findings
    patrol_stale_dependencies
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}stale_deps: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Dead Code Detection${RESET}"
    pre_check_findings=$total_findings
    patrol_dead_code
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}dead_code: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Test Coverage Gaps${RESET}"
    pre_check_findings=$total_findings
    patrol_coverage_gaps
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}coverage: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Documentation Staleness${RESET}"
    pre_check_findings=$total_findings
    patrol_doc_staleness
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}docs: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Performance Baseline${RESET}"
    pre_check_findings=$total_findings
    patrol_performance_baseline
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}performance: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Recurring Failures${RESET}"
    pre_check_findings=$total_findings
    patrol_recurring_failures
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}recurring_failures: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}DORA Degradation${RESET}"
    pre_check_findings=$total_findings
    patrol_dora_degradation
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}dora: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Untested Scripts${RESET}"
    pre_check_findings=$total_findings
    patrol_untested_scripts
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}untested: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Retry Exhaustion${RESET}"
    pre_check_findings=$total_findings
    patrol_retry_exhaustion
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}retry_exhaustion: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    echo -e "  ${BOLD}Dead Pane Reaping${RESET}"
    pre_check_findings=$total_findings
    if [[ -x "$SCRIPT_DIR/sw" ]] && [[ -n "${TMUX:-}" ]]; then
        local reaper_output
        reaper_output=$("$SCRIPT_DIR/sw" reaper --once 2>/dev/null) || true
        local reaped_count=0
        reaped_count=$(echo "$reaper_output" | grep -c "Reaped" 2>/dev/null || true)
        if [[ "${reaped_count:-0}" -gt 0 ]]; then
            total_findings=$((total_findings + reaped_count))
            echo -e "    ${CYAN}●${RESET} Reaped ${reaped_count} dead agent pane(s)"
        else
            echo -e "    ${GREEN}●${RESET} No dead panes found"
        fi
    else
        echo -e "    ${DIM}●${RESET} Skipped (no tmux session or reaper not found)"
    fi
    if [[ "$total_findings" -gt "$pre_check_findings" ]]; then
        patrol_findings_summary="${patrol_findings_summary}reaper: $((total_findings - pre_check_findings)) finding(s); "
    fi
    echo ""

    # ── Stage 2: AI-Powered Confirmation (if enabled) ──
    if [[ "${PREDICTION_ENABLED:-false}" == "true" ]] && type patrol_ai_analyze >/dev/null 2>&1; then
        daemon_log INFO "Intelligence: using AI patrol analysis (prediction enabled)"
        echo -e "  ${BOLD}AI Deep Analysis${RESET}"
        # Sample recent source files for AI analysis
        local sample_files=""
        local git_log_recent=""
        sample_files=$(git diff --name-only HEAD~5 2>/dev/null | head -10 | tr '\n' ',' || echo "")
        git_log_recent=$(git log --oneline -10 2>/dev/null || echo "")
        # Include grep-based findings summary as context for AI confirmation
        if [[ -n "$patrol_findings_summary" ]]; then
            git_log_recent="${git_log_recent}

Patrol pre-filter findings to confirm: ${patrol_findings_summary}"
            daemon_log INFO "Patrol: passing ${total_findings} grep findings to AI for confirmation"
        fi
        if [[ -n "$sample_files" ]]; then
            local ai_findings
            ai_findings=$(patrol_ai_analyze "$sample_files" "$git_log_recent" 2>/dev/null || echo "[]")
            if [[ -n "$ai_findings" && "$ai_findings" != "[]" ]]; then
                local ai_count
                ai_count=$(echo "$ai_findings" | jq 'length' 2>/dev/null || echo "0")
                ai_count=${ai_count:-0}
                total_findings=$((total_findings + ai_count))
                echo -e "    ${CYAN}●${RESET} AI confirmed findings + found ${ai_count} additional issue(s)"
                emit_event "patrol.ai_analysis" "findings=$ai_count" "grep_findings=${patrol_findings_summary:-none}"
            else
                echo -e "    ${GREEN}●${RESET} AI analysis: grep findings confirmed, no additional issues"
            fi
        fi
        echo ""
    else
        daemon_log INFO "Intelligence: using grep-only patrol (prediction disabled, enable with intelligence.prediction_enabled=true)"
    fi

    # ── Meta Self-Improvement Patrol ──
    if [[ -f "$SCRIPT_DIR/sw-patrol-meta.sh" ]]; then
        # shellcheck source=sw-patrol-meta.sh
        source "$SCRIPT_DIR/sw-patrol-meta.sh"
        patrol_meta_run
    fi

    # ── Strategic Intelligence Patrol (requires CLAUDE_CODE_OAUTH_TOKEN) ──
    if [[ -f "$SCRIPT_DIR/sw-strategic.sh" ]] && [[ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]]; then
        # shellcheck source=sw-strategic.sh
        source "$SCRIPT_DIR/sw-strategic.sh"
        strategic_patrol_run || true
    fi

    # ── Summary ──
    emit_event "patrol.completed" "findings=$total_findings" "issues_created=$issues_created" "dry_run=$dry_run"

    echo -e "${PURPLE}${BOLD}━━━ Patrol Summary ━━━${RESET}"
    echo -e "  Findings:       ${total_findings}"
    echo -e "  Issues created: ${issues_created}"
    if [[ "$dry_run" == "true" ]]; then
        echo -e "  ${DIM}(dry run — no issues were created)${RESET}"
    fi
    echo ""

    daemon_log INFO "Patrol complete: ${total_findings} findings, ${issues_created} issues created"

    # Adapt patrol limits based on hit rate (requires daemon-adaptive.sh)
    if type adapt_patrol_limits >/dev/null 2>&1; then
        adapt_patrol_limits "$total_findings" "$PATROL_MAX_ISSUES"
    fi
}

