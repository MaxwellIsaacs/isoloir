#!/usr/bin/env bash
set -euo pipefail
# Smoke test against a running Sealed instance. Needs a built tree (deploy/build.sh).
#
#   deploy/smoke.sh http://127.0.0.1:8830
#   deploy/smoke.sh https://sealed.example.com
#
# Steps: health is ready, the key endpoint answers, the security headers are present, then a
# whole poll with real proofs over HTTP (scripts/8.c-remote-demo.mts), then the downloaded bundle
# is checked with the built recount CLI. Exits 0 only if every step passes.
# Note: it creates one small poll on the target ("Smoke test: where should we eat?").
origin="${1:?usage: deploy/smoke.sh <origin>}"
origin="${origin%/}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

# Use the pinned Node from the flake when it is not already on PATH.
if ! command -v node >/dev/null 2>&1 || [ -z "${SEALED_IN_SHELL:-}${IN_NIX_SHELL:-}" ]; then
  if command -v nix >/dev/null 2>&1; then
    flake_dir="$(mktemp -d)"
    cp flake.nix flake.lock "$flake_dir/"
    SEALED_IN_SHELL=1 nix --extra-experimental-features 'nix-command flakes' develop "path:$flake_dir" \
      --command bash "$root/deploy/smoke.sh" "$origin" && rc=0 || rc=$?
    rm -rf "$flake_dir"
    exit "$rc"
  fi
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail() { echo "smoke FAILED: $*" >&2; exit 1; }
pass() { echo "smoke ok: $*"; }

[ -f packages/recount/dist/cli.js ] || fail "packages/recount/dist/cli.js is missing, run deploy/build.sh first"

# One small fetch helper: prints status, then headers as "name: value", then the body.
cat >"$work/get.mjs" <<'JS'
const res = await fetch(process.argv[2], { redirect: 'manual' });
console.log(`status ${res.status}`);
for (const [k, v] of res.headers) console.log(`${k}: ${v}`);
console.log('');
console.log(await res.text());
JS
get() { node "$work/get.mjs" "$1" >"$2" 2>&1 || fail "cannot reach $1: $(cat "$2")"; }

echo "smoke: target $origin"

get "$origin/api/health" "$work/health"
grep -q '^status 200$' "$work/health" || fail "health answered $(head -1 "$work/health")"
grep -q '"verifier": *"ready"' "$work/health" || fail "health is not ready: $(tail -1 "$work/health")"
pass "health is ready"

get "$origin/.well-known/sealed-key.json" "$work/key"
grep -q '^status 200$' "$work/key" || fail "the key endpoint answered $(head -1 "$work/key")"
grep -q '"pk": *"' "$work/key" || fail "the key document has no pk"
grep -q '"key_id": *"' "$work/key" || fail "the key document has no key_id"
pk="$(sed -n -E 's/.*"pk": *"([^"]+)".*/\1/p' "$work/key" | head -1)"
pass "key endpoint answers"

get "$origin/" "$work/index"
grep -q '^status 200$' "$work/index" || fail "the home page answered $(head -1 "$work/index")"
for file in health index; do
  for h in \
    'cross-origin-opener-policy: same-origin' \
    'cross-origin-embedder-policy: require-corp' \
    'cross-origin-resource-policy: same-origin' \
    'x-content-type-options: nosniff' \
    'referrer-policy: no-referrer' \
    'content-security-policy: ' \
    'permissions-policy: '; do
    grep -qi "^$h" "$work/$file" || fail "header '$h' missing on the $file response"
  done
done
pass "security headers are present"

npx tsx scripts/8.c-remote-demo.mts "$origin" "$work/bundle.json" || fail "the poll flow over HTTP failed"
pass "a whole poll with real proofs went through"

node packages/recount/dist/cli.js "$work/bundle.json" --key "$pk" >"$work/recount" 2>&1 \
  || { cat "$work/recount" >&2; fail "the recount CLI rejected the bundle"; }
grep -q 'RECOUNT MATCHES THE SIGNED TALLY' "$work/recount" || { cat "$work/recount" >&2; fail "the recount CLI did not report a match"; }
pass "the recount CLI verified the bundle"

echo "smoke passed"
