#!/usr/bin/env bash
# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║  Shipwright — Remote Installer                                          ║
# ║  curl -fsSL https://raw.githubusercontent.com/.../install-remote.sh | bash║
# ╚═══════════════════════════════════════════════════════════════════════════╝
#
# It runs on its own, straight from curl: nothing from this repository is there to source.
#
#   SHIPWRIGHT_VERSION       install this release (20.0.1) instead of the newest one
#   SHIPWRIGHT_INSTALL_DIR   where the commands go   (default ~/.local/bin)
#   SHIPWRIGHT_INSTALL_LIB   where the files go      (default ~/.local/lib/shipwright)
#   SHIPWRIGHT_DOWNLOAD_URL  where the release files are, for a mirror or a test
set -euo pipefail

CYAN='\033[38;2;0;212;255m'
GREEN='\033[38;2;74;222;128m'
YELLOW='\033[38;2;250;204;21m'
RED='\033[38;2;248;113;113m'
DIM='\033[2m'
BOLD='\033[1m'
RESET='\033[0m'
WORK=""

info()    { echo -e "${CYAN}${BOLD}▸${RESET} $*"; }
success() { echo -e "${GREEN}${BOLD}✓${RESET} $*"; }
warn()    { echo -e "${YELLOW}${BOLD}⚠${RESET} $*"; }
fail()    { echo -e "${RED}${BOLD}✗${RESET} $*" >&2; exit 1; }
cleanup() { if [[ -n "$WORK" ]]; then rm -rf "$WORK"; fi; }

detect_platform() {
    local os arch
    case "$(uname -s)" in
        Darwin) os="darwin" ;;
        Linux)  os="linux" ;;
        *) fail "Unsupported OS: $(uname -s). Shipwright supports macOS and Linux." ;;
    esac
    case "$(uname -m)" in
        arm64|aarch64) arch="arm64" ;;
        x86_64|amd64)  arch="x86_64" ;;
        *) fail "Unsupported architecture: $(uname -m)" ;;
    esac
    # The archive holds scripts and JavaScript only, so arm64 Linux runs the same one.
    [[ "$os" == "linux" ]] && arch="x86_64"
    echo "${os}-${arch}"
}

check_deps() {
    local cmd
    for cmd in curl tar; do
        command -v "$cmd" >/dev/null 2>&1 || fail "Missing required tool: $cmd"
    done
    command -v bun >/dev/null 2>&1 ||
        fail "Shipwright runs on Bun, which is not on your PATH. Install it from https://bun.sh, open a new shell, and run this again."
    for cmd in git jq tmux; do
        command -v "$cmd" >/dev/null 2>&1 || warn "$cmd is not installed; some commands need it"
    done
}

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{print $1}'
}

download_url() {
    local releases="https://github.com/${SHIPWRIGHT_GITHUB_REPO:-sethdford/shipwright}/releases"
    if [[ -n "${SHIPWRIGHT_DOWNLOAD_URL:-}" ]]; then
        echo "$SHIPWRIGHT_DOWNLOAD_URL"
    elif [[ -n "${SHIPWRIGHT_VERSION:-}" ]]; then
        echo "${releases}/download/v${SHIPWRIGHT_VERSION#v}"
    else
        echo "${releases}/latest/download"
    fi
}

# Leaves the checked release unpacked in $WORK/new.
download() {
    local base="$1" tarball="$2" file want got
    for file in "$tarball" checksums.txt; do
        info "Downloading ${DIM}${base}/${file}${RESET}"
        curl -fsSL --connect-timeout 30 --max-time 300 "${base}/${file}" -o "$WORK/$file" ||
            fail "Could not download ${base}/${file}"
    done
    want="$(awk -v f="$tarball" '$2 == f {print $1}' "$WORK/checksums.txt")"
    got="$(sha256_of "$WORK/$tarball")"
    [[ -n "$want" && "$want" == "$got" ]] ||
        fail "The checksum of ${tarball} is wrong, so nothing was installed. Try again in a minute."
    mkdir "$WORK/new"
    tar -xzf "$WORK/$tarball" -C "$WORK/new" || fail "Could not unpack ${tarball}"
}

# The command-line tool's packages, among them the Claude binary for this machine.
add_packages() {
    local locked=""
    [[ -f "$WORK/new/bun.lock" ]] && locked="--frozen-lockfile"
    info "Adding packages"
    (cd "$WORK/new" && bun install --production --ignore-scripts $locked) >"$WORK/bun.log" 2>&1 ||
        fail "Could not add the packages Shipwright needs, so nothing was installed: $(tail -3 "$WORK/bun.log")"
}

# The release has to run here before it replaces anything.
try_release() {
    local version
    version="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$WORK/new/package.json")"
    [[ "$("$WORK/new/scripts/sw" version 2>&1)" == *"v${version} "* ]] ||
        fail "The downloaded release does not start, so nothing was installed."
    "$WORK/new/scripts/sw" capabilities --json >/dev/null ||
        fail "The downloaded release does not run on this Bun ($(bun --version)), so nothing was installed."
    echo "$version"
}

# Replaces the whole directory, so no file of an older version stays behind.
replace_lib() {
    local lib="$1"
    if [[ -e "$lib" && ! -f "$lib/scripts/sw" && -n "$(ls -A "$lib")" ]]; then
        fail "$lib holds something other than Shipwright, so it was left alone. Set SHIPWRIGHT_INSTALL_LIB to another place."
    fi
    mkdir -p "$(dirname "$lib")"
    rm -rf "$lib.new"
    mv "$WORK/new" "$lib.new"
    rm -rf "$lib"
    mv "$lib.new" "$lib"
}

link_commands() {
    local lib="$1" bin="$2" name
    mkdir -p "$bin"
    for name in shipwright sw cct; do
        ln -sf "$lib/scripts/sw" "$bin/$name"
    done
    success "Commands: ${BOLD}shipwright${RESET}, ${BOLD}sw${RESET}, ${BOLD}cct${RESET} in ${bin}"
    bash "$lib/scripts/install-completions.sh" >/dev/null 2>&1 ||
        warn "Shell completions were not installed for ${SHELL:-this shell}"
}

check_path() {
    local bin="$1" rc
    if [[ ":$PATH:" == *":$bin:"* ]]; then return 0; fi
    case "$(basename "${SHELL:-/bin/bash}")" in
        zsh)  rc="$HOME/.zshrc" ;;
        bash) rc="$HOME/.bashrc" ;;
        fish) warn "$bin is not in your PATH. Run: fish_add_path $bin"; return 0 ;;
        *)    rc="$HOME/.profile" ;;
    esac
    warn "$bin is not in your PATH. Add it, then open a new shell:"
    echo "  echo 'export PATH=\"$bin:\$PATH\"' >> $rc"
}

# Called on the last line, so a download of this script that stops halfway runs nothing.
main() {
    [[ -n "${HOME:-}" ]] || fail "HOME is not set, so there is nowhere to install to"
    local bin="${SHIPWRIGHT_INSTALL_DIR:-$HOME/.local/bin}"
    local lib="${SHIPWRIGHT_INSTALL_LIB:-$HOME/.local/lib/shipwright}"
    local platform version
    check_deps
    platform="$(detect_platform)"
    WORK="$(mktemp -d)"
    trap cleanup EXIT
    download "$(download_url)" "shipwright-${platform}.tar.gz"
    add_packages
    version="$(try_release)"
    replace_lib "$lib"
    link_commands "$lib" "$bin"
    success "Installed Shipwright ${BOLD}v${version}${RESET} to ${lib}"
    check_path "$bin"
    echo ""
    echo "Next:"
    echo "  shipwright init      # set up tmux, hooks and templates"
    echo "  shipwright doctor    # check your setup"
}

main "$@"
