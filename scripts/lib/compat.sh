#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright compat — Cross-platform compatibility helpers               ║
# ║  Source this AFTER color definitions for NO_COLOR + platform support    ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
#
# Usage:
#   source "$SCRIPT_DIR/lib/compat.sh"
#
# Provides:
#   - NO_COLOR / dumb terminal / non-tty detection (auto-blanks color vars)
#   - file_mtime() — cross-platform file modification time (epoch)
#   - sed_i()    — cross-platform sed in-place editing
#   - is_macos() — platform check
#   - date_to_epoch() — a UTC timestamp as an epoch
#   - _smart_int() — a number from the environment, the daemon config or a default

# ─── NO_COLOR support (https://no-color.org/) ─────────────────────────────
# Blanks standard color variables when:
#   - NO_COLOR is set (any value)
#   - TERM is "dumb" (e.g. Emacs shell, CI without tty)
#   - stdout is not a terminal (piped output)
if [[ -n "${NO_COLOR:-}" ]] || [[ "${TERM:-}" == "dumb" ]] || { [[ -z "${SHIPWRIGHT_FORCE_COLOR:-}" ]] && [[ ! -t 1 ]]; }; then
    CYAN='' PURPLE='' BLUE='' GREEN='' YELLOW='' RED='' DIM='' BOLD='' RESET=''
    UNDERLINE='' ITALIC=''
fi

# ─── Platform detection ───────────────────────────────────────────────────
_COMPAT_UNAME="${_COMPAT_UNAME:-$(uname -s 2>/dev/null || echo "Unknown")}"

is_macos() { [[ "$_COMPAT_UNAME" == "Darwin" ]]; }

# ─── sed -i (macOS vs GNU) ────────────────────────────────────────────────
# macOS sed requires '' after -i, GNU sed does not
sed_i() {
    if is_macos; then
        sed -i '' "$@"
    else
        sed -i "$@"
    fi
}

# ─── Cross-platform file modification time (epoch) ────────────────────────
# macOS/BSD: stat -f %m; Linux: stat -c '%Y'
file_mtime() {
    local file="$1" out

    # `-f` means two different things: BSD/macOS reads it as the output FORMAT,
    # GNU coreutils reads it as --file-system. So `stat -f %m FILE` on Linux
    # does not fail cleanly — it prints filesystem information for FILE on
    # stdout. The old `stat -f … || stat -c … || echo 0` chain therefore
    # captured that text (possibly concatenated with the real answer), and
    # callers got something that was not an epoch. Probe each dialect and
    # accept the result only if it actually looks like one.
    out=$(stat -c '%Y' "$file" 2>/dev/null) || out=""
    if [[ "$out" =~ ^[0-9]+$ ]]; then
        printf '%s\n' "$out"
        return 0
    fi

    out=$(stat -f '%m' "$file" 2>/dev/null) || out=""
    if [[ "$out" =~ ^[0-9]+$ ]]; then
        printf '%s\n' "$out"
        return 0
    fi

    printf '0\n'
}

# ─── Cross-platform date helper (BSD date, GNU date, python3) ────────────────
# BSD date (macOS) and GNU date (Linux) disagree on the flags: `-j -f` parses only on BSD and `-d`
# parses free text only on GNU. Scripts call this helper instead of `date -j` or `date -jf`; the
# fitness rule F11-bash-no-bsd-date (tools/arch) enforces that.
#
# date_to_epoch <ts> prints the epoch of a UTC "YYYY-MM-DDTHH:MM:SS[.frac]Z" or "YYYY-MM-DD". On
# invalid input it prints NOTHING and returns 1, so the caller picks its default explicitly, e.g.
# `start=$(date_to_epoch "$ts" || echo 0)`. The shape is checked before any `date` runs.

# True when `date` is GNU coreutils. Probed per call because PATH can change (tests put a
# `date` shim that execs gdate first on macOS).
_compat_date_is_gnu() { date --version >/dev/null 2>&1; }

_compat_is_int() { [[ "${1:-}" =~ ^-?[0-9]+$ ]]; }

date_to_epoch() {
    local s="${1:-}" out="" core
    [[ "$s" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2}))?$ ]] || return 1
    if _compat_date_is_gnu; then
        out=$(date -u -d "$s" +%s 2>/dev/null) || out=""
    elif [[ "$s" == *Z || "$s" != *T* ]]; then
        core="${s%Z}"; core="${core%%.*}"
        if [[ "$core" == *T* ]]; then out=$(TZ=UTC date -j -f "%Y-%m-%dT%H:%M:%S" "$core" +%s 2>/dev/null) || out=""
        else out=$(TZ=UTC date -j -f "%Y-%m-%d %H:%M:%S" "$core 00:00:00" +%s 2>/dev/null) || out=""; fi
    fi
    if ! _compat_is_int "$out" && command -v python3 >/dev/null 2>&1; then
        out=$(python3 -I -c 'import sys, datetime as d
s = sys.argv[1]
dt = d.datetime.fromisoformat(s[:-1] + "+00:00" if s.endswith("Z") else (s if "T" in s else s + "T00:00:00+00:00"))
print(int(dt.timestamp()))' "$s" 2>/dev/null) || out=""
    fi
    _compat_is_int "$out" || return 1
    printf '%s\n' "$out"
}

# ─── Models and settings ─────────────────────────────────────────────────
source "$(dirname "${BASH_SOURCE[0]}")/models.sh"

# _smart_int <config_key> <default>
# Read int from daemon-config with env override and default fallback
_smart_int() {
    local key="$1" default="$2"

    # Sanitize key to alphanumeric/underscore/dot only (prevents eval injection)
    if [[ ! "$key" =~ ^[a-zA-Z_][a-zA-Z0-9_.]*$ ]]; then
        echo "$default"
        return
    fi

    # Env override: config.key.path → SW_KEY_PATH
    local env_key
    env_key="SW_$(echo "$key" | tr '[:lower:].' '[:upper:]_')"
    local env_val=""
    env_val="${!env_key:-}"
    if [[ -n "$env_val" ]]; then
        echo "$env_val"
        return
    fi

    # Daemon config
    local cfg="${DAEMON_CONFIG:-${WORK_DIR:-.}/.claude/daemon-config.json}"
    if [[ -f "$cfg" ]]; then
        local cfg_val
        cfg_val=$(jq -r --arg k "$key" 'getpath($k | split(".")) // empty' "$cfg" 2>/dev/null || true)
        if [[ -n "$cfg_val" && "$cfg_val" != "null" ]]; then
            echo "$cfg_val"
            return
        fi
    fi

    echo "$default"
}
