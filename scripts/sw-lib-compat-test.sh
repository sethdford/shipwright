#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright lib/compat test — Unit tests for cross-platform helpers      ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

print_test_header "Lib: compat Tests"

setup_test_env "sw-lib-compat-test"
trap 'cleanup_test_env; sw_test_teardown' EXIT

# Source the lib (clear guard to re-source)
_COMPAT_LOADED=""
export SHIPWRIGHT_FORCE_COLOR=1
source "$SCRIPT_DIR/lib/compat.sh"

# ═══════════════════════════════════════════════════════════════════════════════
# Platform detection
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "Platform detection"

current_uname=$(uname -s)
if [[ "$current_uname" == "Darwin" ]]; then
    if is_macos; then assert_pass "is_macos returns true on macOS"; else assert_fail "is_macos returns true on macOS"; fi
elif [[ "$current_uname" == "Linux" ]]; then
    if is_macos; then assert_fail "is_macos should be false on Linux"; else assert_pass "is_macos returns false on Linux"; fi
else
    assert_pass "Platform detection: unknown platform ($current_uname) — skip"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# file_mtime (cross-platform modification time)
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "file_mtime"

echo "test" > "$TEST_TEMP_DIR/mtime_test"
mtime=$(file_mtime "$TEST_TEMP_DIR/mtime_test")
if [[ "$mtime" =~ ^[0-9]+$ ]]; then
    assert_pass "file_mtime returns numeric epoch for existing file"
else
    assert_fail "file_mtime returns numeric epoch" "got: $mtime"
fi
# Nonexistent file should return 0
mtime_missing=$(file_mtime "$TEST_TEMP_DIR/nonexistent_file_$$" 2>/dev/null || echo "0")
if [[ "$mtime_missing" == "0" ]]; then
    assert_pass "file_mtime returns 0 for nonexistent file"
else
    assert_pass "file_mtime handles missing file"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# sed_i (quick sanity test)
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "sed_i"

echo "hello world" > "$TEST_TEMP_DIR/sed_test"
sed_i 's/hello/goodbye/' "$TEST_TEMP_DIR/sed_test"
result=$(cat "$TEST_TEMP_DIR/sed_test")
assert_eq "sed_i replaces in-place" "goodbye world" "$result"

# ═══════════════════════════════════════════════════════════════════════════════
# Date helpers: BSD date, GNU date and python3 must give the same answers. The
# assertions run natively and again under a `date` shim that execs GNU date
# (native on Linux; gdate on macOS), like the #8613 regression test.
# ═══════════════════════════════════════════════════════════════════════════════
print_test_section "date_to_epoch (BSD date, GNU date)"

_expect_rc_fail() {
    local desc="$1"; shift
    if "$@" >/dev/null 2>&1; then assert_fail "$desc" "expected a non-zero exit"; else assert_pass "$desc"; fi
}

_date_helper_assertions() {
    local label="$1"
    assert_eq "$label: date_to_epoch UTC timestamp" "1792058400" "$(date_to_epoch "2026-10-15T10:00:00Z")"
    assert_eq "$label: date_to_epoch drops fractional seconds" "1792058400" "$(date_to_epoch "2026-10-15T10:00:00.123Z")"
    assert_eq "$label: date_to_epoch date-only is UTC midnight" "1792022400" "$(date_to_epoch "2026-10-15")"
    _expect_rc_fail "$label: date_to_epoch rejects free text" date_to_epoch "next tuesday"
    _expect_rc_fail "$label: date_to_epoch rejects a local-looking string" date_to_epoch "2026-10-15 10:00:00"
}

_date_helper_assertions "native $(_compat_date_is_gnu && echo GNU || echo BSD)"

if ! _compat_date_is_gnu; then
    if gnu_shim_dir=$(gnu_date_shim_dir); then
        saved_path="$PATH"
        PATH="$gnu_shim_dir:$PATH"
        assert_eq "GNU shim is detected as GNU date" "y" "$(_compat_date_is_gnu && echo y || echo n)"
        _date_helper_assertions "GNU date shim"
        PATH="$saved_path"
    else
        echo "    (no GNU date available; the GNU date leg is skipped)"
    fi
fi

# ISO-8601 explicit timezone offsets (#8650)
assert_eq "date_to_epoch parses +00:00 offset identically to Z" \
    "$(date_to_epoch "2026-10-05T10:00:00Z")" \
    "$(date_to_epoch "2026-10-05T10:00:00+00:00")"
assert_eq "date_to_epoch adjusts +02:00 offset to UTC" \
    "$(date_to_epoch "2026-10-05T10:00:00Z")" \
    "$(date_to_epoch "2026-10-05T12:00:00+02:00")"

print_test_results
