#!/usr/bin/env bash
# Task 10.a: reproducibility checks for a release.
#   1. The committed circuit artifact is what the source compiles to with the pinned compiler.
#   2. Two builds from clean give byte-identical output under packages/*/dist and apps/web/dist.
#   3. Node is the major the flake pins.
#   4. The lockfile is in sync and every dependency version in every package.json is exact.
#   5. git ls-files holds no build output, database, key, node_modules, report file or big file
#      (only when git metadata is present; the verifier runs in an export without it).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
root="$PWD"

fail() { echo "10.a repro FAILED: $*" >&2; exit 1; }

# Files over 3 MB that may be tracked: the proving reference string served from /crs/.
BIG_ALLOW=(
  "apps/web/public/crs/g1_compressed.dat"
)
BIG_LIMIT=$((3 * 1024 * 1024))

echo "10.a repro: node version"
# docs/toolchain-spike.md records the Node the flake (pkgs.nodejs_22) gives: 22.23.5.
want="$(grep -oE 'Node 22\.[0-9]+' docs/toolchain-spike.md | head -1 | sed 's/^Node //')"
[ -n "$want" ] || fail "docs/toolchain-spike.md names no Node 22.x version"
have="$(node -p 'process.version.slice(1)')"
grep -qE 'pkgs\.nodejs_22\b' flake.nix || fail "flake.nix no longer pins pkgs.nodejs_22"
[ "${have%%.*}" = "${want%%.*}" ] || fail "node is $have, the flake pins $want (a different major)"
want_mm="$(echo "$want" | cut -d. -f1,2)"
have_mm="$(echo "$have" | cut -d. -f1,2)"
if [ "$have_mm" != "$want_mm" ]; then echo "10.a repro: note: node is $have, the spike measured $want (same major)"; fi
echo "10.a repro: node $have (flake pins $want)"

echo "10.a repro: exact dependency versions"
node -e '
const fs = require("fs");
const files = ["package.json", ...["packages", "apps"].flatMap((d) => fs.readdirSync(d).map((n) => `${d}/${n}/package.json`).filter((f) => fs.existsSync(f)))];
const exact = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const bad = [];
for (const f of files) {
  const p = JSON.parse(fs.readFileSync(f, "utf8"));
  for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, v] of Object.entries(p[k] || {})) if (!exact.test(v)) bad.push(`${f}: ${k} ${name} ${v}`);
  }
}
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log(`10.a repro: ${files.length} package.json files, all versions exact`);
' || fail "a dependency version is not exact"

echo "10.a repro: npm ci --dry-run against the lockfile"
# Run in a copy that holds only the manifests, so the dry run can never touch node_modules here.
lockdir="$(mktemp -d)"
hashdir="$(mktemp -d)"
trap 'rm -rf "$lockdir" "$hashdir"' EXIT
cp package.json package-lock.json "$lockdir/"
for f in packages/*/package.json apps/*/package.json; do
  mkdir -p "$lockdir/$(dirname "$f")"
  cp "$f" "$lockdir/$f"
done
[ -f .npmrc ] && cp .npmrc "$lockdir/"
if ! (cd "$lockdir" && npm ci --dry-run --ignore-scripts --offline --no-audit --no-fund >"$hashdir/npm-ci.log" 2>&1); then
  # --offline needs every tarball in the cache; without the cache npm can still check the tree.
  (cd "$lockdir" && npm ci --dry-run --ignore-scripts --no-audit --no-fund >"$hashdir/npm-ci.log" 2>&1) || {
    tail -20 "$hashdir/npm-ci.log" >&2
    fail "npm ci --dry-run says the lockfile is not in sync"
  }
fi
if grep -qiE "in sync|missing from lock|invalid" "$hashdir/npm-ci.log"; then
  tail -20 "$hashdir/npm-ci.log" >&2
  fail "npm ci --dry-run reported a lockfile mismatch"
fi
echo "10.a repro: lockfile in sync"

echo "10.a repro: circuit artifact check"
node scripts/compile-circuit.mjs --check || fail "node scripts/compile-circuit.mjs --check"

build_and_hash() {
  local out="$1"
  rm -rf packages/*/dist apps/web/dist
  npm run build >"$out.log" 2>&1 || { tail -30 "$out.log" >&2; fail "npm run build failed (see $out.log)"; }
  find packages/*/dist apps/web/dist -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum >"$out"
  [ -s "$out" ] || fail "the build produced no files"
}

echo "10.a repro: build one"
build_and_hash "$hashdir/one"
echo "10.a repro: build two"
build_and_hash "$hashdir/two"
if ! cmp -s "$hashdir/one" "$hashdir/two"; then
  diff "$hashdir/one" "$hashdir/two" | head -40 >&2
  fail "two builds from clean differ"
fi
echo "10.a repro: two builds identical ($(wc -l <"$hashdir/one") files)"

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "10.a repro: tracked files"
  tracked="$(git ls-files)"
  bad="$(echo "$tracked" | grep -E '(^|/)(dist|build|coverage|playwright-report|test-results|node_modules)/|\.db(-shm|-wal)?$|\.sqlite3?$|server-key\.json$|\.(pem|key)$|(^|/)(DONE|TESTS|BLOCKED)\.md$|\.tsbuildinfo$' || true)"
  [ -z "$bad" ] || { echo "$bad" >&2; fail "build output, a database, a key, node_modules or a report file is tracked"; }
  big=""
  while IFS= read -r f; do
    [ -f "$f" ] || continue
    size="$(stat -c %s "$f")"
    [ "$size" -le "$BIG_LIMIT" ] && continue
    allowed=0
    for a in "${BIG_ALLOW[@]}"; do [ "$f" = "$a" ] && allowed=1; done
    [ "$allowed" = 1 ] || big="$big$f ($size bytes)"$'\n'
  done <<<"$tracked"
  [ -z "$big" ] || { printf '%s' "$big" >&2; fail "a tracked file is over 3 MB and not on the allow list"; }
  echo "10.a repro: $(echo "$tracked" | wc -l) tracked files clean"
else
  echo "10.a repro: no git metadata, tracked file check skipped"
fi

echo "10.a repro ok"
