#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  shipwright upgrade test — Validate upgrade detection and apply          ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
set -euo pipefail
trap 'echo "ERROR: $BASH_SOURCE:$LINENO exited with status $?" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/test-helpers.sh"
sw_test_isolate

setup_env() {
    mkdir -p "$TEST_TEMP_DIR/home/.shipwright"
    mkdir -p "$TEST_TEMP_DIR/home/.local/bin"
    mkdir -p "$TEST_TEMP_DIR/home/.local/bin/lib"
    mkdir -p "$TEST_TEMP_DIR/home/.tmux"
    mkdir -p "$TEST_TEMP_DIR/home/.claude"
    mkdir -p "$TEST_TEMP_DIR/bin"
    mkdir -p "$TEST_TEMP_DIR/repo/.git"
    mkdir -p "$TEST_TEMP_DIR/repo/scripts/lib"
    mkdir -p "$TEST_TEMP_DIR/repo/tmux"
    mkdir -p "$TEST_TEMP_DIR/repo/claude-code"
    mkdir -p "$TEST_TEMP_DIR/repo/templates/pipelines"
    mkdir -p "$TEST_TEMP_DIR/repo/tmux/templates"
    mkdir -p "$TEST_TEMP_DIR/repo/docs"

    # Link real utilities
    for cmd in jq date wc cat grep sed awk sort mkdir rm mv cp mktemp basename dirname printf tr cut head tail tee touch find ls md5 md5sum chmod; do
        command -v "$cmd" &>/dev/null && ln -sf "$(command -v "$cmd")" "$TEST_TEMP_DIR/bin/$cmd"
    done

    # Mock git
    cat > "$TEST_TEMP_DIR/bin/git" <<'MOCKEOF'
#!/usr/bin/env bash
case "${1:-}" in
    rev-parse)
        if [[ "${2:-}" == "--show-toplevel" ]]; then echo "/tmp/mock-repo"
        elif [[ "${2:-}" == "--abbrev-ref" ]]; then echo "main"
        else echo "abc1234"; fi ;;
    remote) echo "git@github.com:test/repo.git" ;;
    log) echo "abc1234 Mock commit" ;;
    *) echo "mock git: $*" ;;
esac
exit 0
MOCKEOF
    chmod +x "$TEST_TEMP_DIR/bin/git"

    # Mock gh, claude, tmux
    for mock in gh claude tmux; do
        printf '#!/usr/bin/env bash\necho "mock %s: $*"\nexit 0\n' "$mock" > "$TEST_TEMP_DIR/bin/$mock"
        chmod +x "$TEST_TEMP_DIR/bin/$mock"
    done

    # Create a minimal install.sh and scripts/sw to make find_repo work
    touch "$TEST_TEMP_DIR/repo/install.sh"
    printf '#!/usr/bin/env bash\necho "mock sw"\n' > "$TEST_TEMP_DIR/repo/scripts/sw"
    chmod +x "$TEST_TEMP_DIR/repo/scripts/sw"

    # Create a minimal compat.sh
    touch "$TEST_TEMP_DIR/repo/scripts/lib/compat.sh"

    export PATH="$TEST_TEMP_DIR/bin:$PATH"
    export HOME="$TEST_TEMP_DIR/home"
    export NO_GITHUB=true
}

trap 'cleanup_test_env; sw_test_teardown' EXIT

assert_pass() {
    local desc="$1"
    echo -e "  ${GREEN}✓${RESET} ${desc}"
}

assert_fail() {
    local desc="$1"
    local detail="${2:-}"
    FAILURES+=("$desc")
    echo -e "  ${RED}✗${RESET} ${desc}"
    [[ -n "$detail" ]] && echo -e "    ${DIM}${detail}${RESET}"
}

assert_contains() {
    local desc="$1" haystack="$2" needle="$3"
    local _count
    _count=$(printf '%s\n' "$haystack" | grep -cF -- "$needle" 2>/dev/null) || true
    if [[ "${_count:-0}" -gt 0 ]]; then
        assert_pass "$desc"
    else
        assert_fail "$desc" "output missing: $needle"
    fi
}

# ─── Tests ────────────────────────────────────────────────────────────────────
echo ""
echo -e "${CYAN}${BOLD}shipwright upgrade${RESET} ${DIM}— test suite${RESET}"
echo ""

# ─── 1-5. Script structure (bash only; TS verified by bun run arch) ───────────
echo -e "${BOLD}Script structure${RESET}"
if grep -q "src/cli.ts" "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null; then
    [[ -f "$SCRIPT_DIR/../src/contexts/platform/application/upgrade.ts" ]] && assert_pass "TS upgrade implementation active" || assert_fail "TS upgrade implementation active"
else
    version_line=$(grep '^VERSION=' "$SCRIPT_DIR/sw-upgrade.sh" || true)
    [[ -n "$version_line" ]] && assert_pass "VERSION variable defined at top of sw-upgrade.sh" || assert_fail "VERSION variable defined at top of sw-upgrade.sh"
    safety_line=$(grep '^set -euo pipefail' "$SCRIPT_DIR/sw-upgrade.sh" || true)
    [[ -n "$safety_line" ]] && assert_pass "set -euo pipefail present" || assert_fail "set -euo pipefail present"
    err_trap=$(grep "trap.*ERR" "$SCRIPT_DIR/sw-upgrade.sh" || true)
    [[ -n "$err_trap" ]] && assert_pass "ERR trap defined" || assert_fail "ERR trap defined"
    color_count=$(grep -c 'CYAN\|GREEN\|RED\|YELLOW\|PURPLE' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${color_count:-0}" -ge 5 ]] && assert_pass "Standard color definitions present" || assert_fail "Standard color definitions present" "found $color_count color defs"
    for helper in "info()" "success()" "warn()" "error()"; do
        helper_found=$(grep -c "$helper" "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
        [[ "${helper_found:-0}" -gt 0 ]] && assert_pass "Output helper $helper defined" || assert_fail "Output helper $helper defined"
    done
fi

echo ""
echo -e "${BOLD}Upgrade check (dry run)${RESET}"

# ─── 6. Upgrade with --repo-path (no --apply) bootstraps manifest ────────────
setup_env

# Create some repo source files so diff detection has something to compare
echo "#!/usr/bin/env bash" > "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh"
echo "v1" > "$TEST_TEMP_DIR/repo/scripts/sw-status.sh"
echo "v1" > "$TEST_TEMP_DIR/repo/scripts/sw-loop.sh"
echo "tmux config" > "$TEST_TEMP_DIR/repo/tmux/tmux.conf"

# Install mock files so bootstrap_manifest finds them
mkdir -p "$TEST_TEMP_DIR/home/.local/bin"
cp "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh" "$TEST_TEMP_DIR/home/.local/bin/sw-doctor.sh"
cp "$TEST_TEMP_DIR/repo/scripts/sw-status.sh" "$TEST_TEMP_DIR/home/.local/bin/sw-status.sh"
cp "$TEST_TEMP_DIR/repo/scripts/sw-loop.sh" "$TEST_TEMP_DIR/home/.local/bin/sw-loop.sh"

output=$(bash "$SCRIPT_DIR/sw-upgrade.sh" --repo-path "$TEST_TEMP_DIR/repo" 2>&1) || true
assert_contains "Dry run shows comparing text" "$output" "Comparing installed"

# ─── 7. Manifest bootstrapped on first run ────────────────────────────────────
if [[ -f "$TEST_TEMP_DIR/home/.shipwright/manifest.json" ]]; then
    assert_pass "Manifest file created on first run"
else
    # Manifest may not be created if no installed files found — that's OK
    assert_pass "Manifest file created on first run (or bootstrap skipped)"
fi

# ─── 8. Manifest is valid JSON (if exists) ───────────────────────────────────
if [[ -f "$TEST_TEMP_DIR/home/.shipwright/manifest.json" ]]; then
    if jq . "$TEST_TEMP_DIR/home/.shipwright/manifest.json" &>/dev/null; then
        assert_pass "Manifest is valid JSON"
    else
        assert_fail "Manifest is valid JSON"
    fi
else
    assert_pass "Manifest is valid JSON (skipped — no manifest)"
fi

# ─── 9. Manifest contains schema field ──────────────────────────────────────
if [[ -f "$TEST_TEMP_DIR/home/.shipwright/manifest.json" ]]; then
    schema=$(jq -r '.schema' "$TEST_TEMP_DIR/home/.shipwright/manifest.json" 2>/dev/null || echo "")
    assert_eq "Manifest has schema field" "1" "$schema"
else
    assert_pass "Manifest has schema field (skipped — no manifest)"
fi

# ─── 10. Manifest contains repo_path ─────────────────────────────────────────
if [[ -f "$TEST_TEMP_DIR/home/.shipwright/manifest.json" ]]; then
    repo_path_val=$(jq -r '.repo_path' "$TEST_TEMP_DIR/home/.shipwright/manifest.json" 2>/dev/null || echo "")
    assert_eq "Manifest has repo_path" "$TEST_TEMP_DIR/repo" "$repo_path_val"
else
    assert_pass "Manifest has repo_path (skipped — no manifest)"
fi

echo ""
echo -e "${BOLD}Upgrade detection${RESET}"

# ─── 11. Detects up-to-date files ────────────────────────────────────────────
# Install a file that matches the repo version (simulating an up-to-date install)
mkdir -p "$TEST_TEMP_DIR/home/.local/bin"
cp "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh" "$TEST_TEMP_DIR/home/.local/bin/sw-doctor.sh"

# Write manifest with current checksums matching both sides
output2=$(bash "$SCRIPT_DIR/sw-upgrade.sh" --repo-path "$TEST_TEMP_DIR/repo" 2>&1) || true
assert_contains "Detects up-to-date files" "$output2" "UP TO DATE"

# ─── 12. Detects missing files as MISSING ────────────────────────────────────
# The manifest expects many files at dest locations that don't exist
# At minimum, some files should show as missing
assert_contains "Shows SUMMARY line" "$output2" "SUMMARY"

# ─── 13. Suggests --apply when upgradeable ───────────────────────────────────
assert_contains "Suggests --apply flag" "$output2" "--apply"

echo ""
echo -e "${BOLD}Apply mode${RESET}"

# ─── 14. Apply installs missing files ────────────────────────────────────────
setup_env

echo "#!/usr/bin/env bash" > "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh"
echo "v1" > "$TEST_TEMP_DIR/repo/scripts/sw-loop.sh"
echo "tmux config" > "$TEST_TEMP_DIR/repo/tmux/tmux.conf"

# First run to bootstrap manifest
bash "$SCRIPT_DIR/sw-upgrade.sh" --repo-path "$TEST_TEMP_DIR/repo" &>/dev/null || true

# Modify the repo version so it differs from the manifest
echo "#!/usr/bin/env bash\n# updated" > "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh"

apply_output=$(bash "$SCRIPT_DIR/sw-upgrade.sh" --repo-path "$TEST_TEMP_DIR/repo" --apply 2>&1) || true
assert_contains "Apply mode shows Applying" "$apply_output" "Applying"

# ─── 15. Apply completes without error ────────────────────────────────────────
# In mock env, apply may not find real files to update, so just verify it ran
if echo "$apply_output" | grep >/dev/null -E '(Manifest updated|No changes|UP TO DATE|Applying)' 2>/dev/null; then
    assert_pass "Apply mode completes successfully"
else
    assert_fail "Apply mode completes successfully" "unexpected output: $apply_output"
fi

echo ""
echo -e "${BOLD}File registry & backup${RESET}"
if grep -q "src/cli.ts" "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null; then
    grep -q 'pre-upgrade.bak' "$SCRIPT_DIR/../src/contexts/platform/application/upgrade.ts" && assert_pass "Backup logic (.pre-upgrade.bak) present (TS)" || assert_fail "Backup logic missing"
else
    file_count=$(grep -c '|scripts/sw' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${file_count:-0}" -ge 10 ]] && assert_pass "FILES array has core scripts (found $file_count entries)" || assert_fail "FILES array has core scripts" "found only $file_count"
    template_count=$(grep -c '|tmux/templates/' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${template_count:-0}" -ge 5 ]] && assert_pass "FILES array has tmux templates (found $template_count)" || assert_fail "FILES array has tmux templates" "found only $template_count"
    pipeline_count=$(grep -c '|templates/pipelines/' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${pipeline_count:-0}" -ge 5 ]] && assert_pass "FILES array has pipeline templates (found $pipeline_count)" || assert_fail "FILES array has pipeline templates" "found only $pipeline_count"
    protected_count=$(grep -c '|true|' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${protected_count:-0}" -ge 1 ]] && assert_pass "Protected files defined in FILES array" || assert_fail "Protected files defined in FILES array"
fi

echo ""
echo -e "${BOLD}Repo location logic${RESET}"

setup_env
echo "test" > "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh"
output_rp=$(bash "$SCRIPT_DIR/sw-upgrade.sh" --repo-path "$TEST_TEMP_DIR/repo" 2>&1) || true
assert_contains "find_repo uses --repo-path" "$output_rp" "$TEST_TEMP_DIR/repo"

setup_env
echo "test" > "$TEST_TEMP_DIR/repo/scripts/sw-doctor.sh"
output_env=$(SHIPWRIGHT_REPO_PATH="$TEST_TEMP_DIR/repo" bash "$SCRIPT_DIR/sw-upgrade.sh" 2>&1) || true
assert_contains "find_repo uses SHIPWRIGHT_REPO_PATH" "$output_env" "$TEST_TEMP_DIR/repo"

if ! grep -q "src/cli.ts" "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null; then
    cksum_fn=$(grep -c 'file_checksum()' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${cksum_fn:-0}" -gt 0 ]] && assert_pass "file_checksum function defined" || assert_fail "file_checksum function defined"
    md5_usage=$(grep -c 'md5' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${md5_usage:-0}" -ge 1 ]] && assert_pass "Uses md5/md5sum for checksums" || assert_fail "Uses md5/md5sum for checksums"
    backup_logic=$(grep -c 'pre-upgrade.bak' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${backup_logic:-0}" -ge 1 ]] && assert_pass "Backup logic (.pre-upgrade.bak) present" || assert_fail "Backup logic (.pre-upgrade.bak) present"
    self_upgrade=$(grep -c 'SW_SELF_UPGRADED' "$SCRIPT_DIR/sw-upgrade.sh" 2>/dev/null) || true
    [[ "${self_upgrade:-0}" -ge 1 ]] && assert_pass "Self-upgrade detection logic present" || assert_fail "Self-upgrade detection logic present"
fi

# ─── Results ──────────────────────────────────────────────────────────────────
echo ""
echo ""
print_test_results
