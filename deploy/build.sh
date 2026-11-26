#!/usr/bin/env bash
set -euo pipefail
# Builds Sealed with the pinned toolchain from the flake, then prints the circuit artifact hashes
# so they can be compared with the ones the recount CLI and the footer show.
#
#   deploy/build.sh
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

nix --extra-experimental-features 'nix-command flakes' develop --command bash -c \
  'npm ci --fetch-timeout=600000 --fetch-retries=5 && npm run build'

manifest=packages/zk/artifacts/manifest.json
[ -f "$manifest" ] || { echo "build.sh: $manifest is missing" >&2; exit 1; }
echo "artifact hashes from $manifest:"
sed -n -E 's/^ *"(circuit|noir|bb|[a-z_]*sha256)": *"([^"]*)".*/  \1 \2/p' "$manifest"
for f in packages/server/dist/main.js packages/recount/dist/cli.js apps/web/dist/index.html; do
  [ -f "$f" ] || { echo "build.sh: $f was not built" >&2; exit 1; }
done
echo "build ok"
