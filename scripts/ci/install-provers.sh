#!/usr/bin/env bash
# Puts Lean, the named system packages and, with --checkers, our Rust checkers on a CI machine, all at the same time:
# every pipeline run waits for the slowest check, and one after the other these took half a minute more.
# Usage: install-provers.sh [--checkers] [package...]
set -euo pipefail

CHECKERS=0
if [[ "${1:-}" == "--checkers" ]]; then
    CHECKERS=1
    shift
fi

LEAN_VERSION="4.37.1"
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
LEAN_HOME="$HOME/.local/lean4"
RELEASE="https://github.com/leanprover/lean4/releases/download/v${LEAN_VERSION}/lean-${LEAN_VERSION}-linux.tar.zst"

install_packages() {
    sudo apt-get update -qq
    sudo apt-get install -y -qq "$@"
}

install_lean() {
    local archive
    archive=$(mktemp)
    mkdir -p "$LEAN_HOME"
    curl -fsSL --retry 3 "$RELEASE" -o "$archive"
    tar --zstd -xf "$archive" -C "$LEAN_HOME" --strip-components=1
    rm -f "$archive"
    "$LEAN_HOME/bin/lean" --version
}

build_checkers() {
    local crate
    for crate in dual-kernel-rs binary-verifier-rs sandbox-rs tcb-kernel-rs; do
        cargo build --release --manifest-path "$ROOT/native/$crate/Cargo.toml"
    done
}

# The archive needs zstd before anything else can start.
command -v zstd >/dev/null || install_packages zstd

jobs_started=()
install_lean &
jobs_started+=("$!")
if [[ $# -gt 0 ]]; then
    install_packages "$@" &
    jobs_started+=("$!")
fi
if [[ "$CHECKERS" -eq 1 ]]; then
    build_checkers &
    jobs_started+=("$!")
fi

failed=0
for job in "${jobs_started[@]}"; do
    wait "$job" || failed=1
done
[[ "$failed" -eq 0 ]] || { echo "Not everything could be installed; the reason is above" >&2; exit 1; }
if [[ -n "${GITHUB_PATH:-}" ]]; then echo "$LEAN_HOME/bin" >>"$GITHUB_PATH"; fi
