#!/usr/bin/env bash
# Sealed gate driver. gosplan runs `bash gates/run.sh <test|lint|build>` in a clean
# export of a task branch: no node_modules, a fresh HOME, no git metadata.
#
# What it does:
#   1. Re-enters itself inside the flake dev shell, so Node, npm and the Playwright
#      Chromium are the pinned ones whatever PATH the caller has.
#   2. Installs npm dependencies from package-lock.json if they are not there yet.
#   3. Runs the stage. The test stage also runs every gates/*.gate.sh in the tree.
#
# Caches that are safe to share between runs live outside the export, in
# $SEALED_CACHE_DIR (default /tmp/sealed-gate-cache-<uid>): npm's download cache and
# the proving reference string that bb.js would otherwise download every time.
#
# This file is locked by nightrunner.toml. Tasks must not edit it.
set -euo pipefail

stage="${1:?usage: gates/run.sh <test|lint|build>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

if [ -z "${SEALED_IN_SHELL:-}" ]; then
  cache="${SEALED_CACHE_DIR:-/tmp/sealed-gate-cache-$(id -u)}"
  mkdir -p "$cache/npm" "$cache/bb-crs" "$cache/xdg"
  export SEALED_CACHE_DIR="$cache" SEALED_IN_SHELL=1
  # gosplan may be started from a service with a minimal PATH (that is how the old
  # voterchain verifier died: `which` was not on the unit's PATH). Look for nix in
  # the usual NixOS places before giving up.
  nix_bin="$(command -v nix 2>/dev/null || true)"
  if [ -z "$nix_bin" ]; then
    for cand in /run/current-system/sw/bin/nix /nix/var/nix/profiles/default/bin/nix "$HOME/.nix-profile/bin/nix"; do
      if [ -x "$cand" ]; then nix_bin="$cand"; break; fi
    done
  fi
  if [ -n "$nix_bin" ]; then
    # Evaluate the flake from a copy that holds only flake.nix and flake.lock, so
    # nix never copies node_modules or build output into the store.
    flake_dir="$(mktemp -d)"
    trap 'rm -rf "$flake_dir"' EXIT
    cp flake.nix flake.lock "$flake_dir/"
    XDG_CACHE_HOME="$cache/xdg" "$nix_bin" --extra-experimental-features 'nix-command flakes' \
      develop "path:$flake_dir" --command bash "$root/gates/run.sh" "$@"
    exit $?
  fi
  if [ "${SEALED_ALLOW_HOST_TOOLS:-}" != 1 ]; then
    echo "gates/run.sh: nix not found. Install nix, or set SEALED_ALLOW_HOST_TOOLS=1 to use node and npm from PATH (not reproducible)." >&2
    exit 1
  fi
  echo "gates/run.sh: SEALED_ALLOW_HOST_TOOLS=1, using the tools on PATH (not reproducible)" >&2
fi

export npm_config_cache="$SEALED_CACHE_DIR/npm"
export CRS_PATH="$SEALED_CACHE_DIR/bb-crs"
export CI=1
export npm_config_update_notifier=false
export npm_config_fund=false
export npm_config_audit=false

if [ ! -f package.json ] || [ ! -f package-lock.json ]; then
  echo "gates/run.sh: package.json and package-lock.json must exist at the repo root" >&2
  exit 1
fi

if [ ! -f node_modules/.sealed-installed ]; then
  ok=0
  for attempt in 1 2 3; do
    rm -rf node_modules
    if npm ci --fetch-timeout=600000 --fetch-retries=5; then ok=1; break; fi
    echo "gates/run.sh: npm ci failed (attempt $attempt), retrying" >&2
    sleep $((attempt * 10))
  done
  [ "$ok" = 1 ] || { echo "gates/run.sh: npm ci failed three times" >&2; exit 1; }
  touch node_modules/.sealed-installed
fi

run_task_gates() {
  shopt -s nullglob
  local gates=(gates/*.gate.sh)
  if [ "${#gates[@]}" -eq 0 ]; then
    echo "gates/run.sh: no gates/*.gate.sh in the tree; every task must add its own" >&2
    exit 1
  fi
  local g
  for g in "${gates[@]}"; do
    echo "=== gate $g"
    bash "$g"
    echo "=== gate $g passed"
  done
}

case "$stage" in
  test)
    npm test
    npm run e2e
    run_task_gates
    ;;
  lint)
    npm run lint
    ;;
  build)
    npm run build
    ;;
  *)
    echo "gates/run.sh: unknown stage '$stage'" >&2
    exit 2
    ;;
esac
