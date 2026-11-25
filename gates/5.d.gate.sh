#!/usr/bin/env bash
# Gate for task 5.d: the sealed-recount CLI. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "5.d gate FAILED: $*" >&2; exit 1; }
DIR=packages/recount/src

echo "5.d: test titles"
for t in \
  "an honest bundle exits 0 and ends with RECOUNT MATCHES THE SIGNED TALLY" \
  "a sealed bundle exits 0 and says results are not open yet" \
  "each tampered fixture exits 1 and names its failing step" \
  "json output is a schema valid report" \
  "a pinned key that does not match exits 1 at checkpoint" \
  "stdin input works" \
  "a missing file or invalid json exits 2" \
  "url input fetches bundle and key from the given origin only" \
  "output has no ansi codes when not a tty" \
  "version prints the circuit hashes"; do
  grep -rqF -- "$t" "$DIR" || fail "title not found: $t"
done
[ -f packages/recount/README.md ] || fail "README.md missing"

if [ ! -f packages/recount/dist/cli.js ] || [ ! -f packages/protocol/dist/bundle/index.js ] || [ ! -f packages/zk/dist/node.js ]; then
  echo "5.d: build output missing, running npm run build"
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi

echo "5.d: unit tests"
npx vitest run packages/recount >/dev/null 2>&1 || fail "vitest on packages/recount"

CLI=packages/recount/dist/cli.js
export HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9
last() { grep -v "Generated proof" | grep . | tail -n 1; }

echo "5.d: honest fixture with the network unreachable"
out="$(node $CLI fixtures/bundles/single-5.json 2>&1)" && rc=0 || rc=$?
[ "$rc" -eq 0 ] || fail "single-5 exited $rc"
[ "$(printf '%s\n' "$out" | last)" = "RECOUNT MATCHES THE SIGNED TALLY" ] || fail "single-5 last line"

echo "5.d: bad-tally"
out="$(node $CLI fixtures/bundles/bad-tally.json 2>&1)" && rc=0 || rc=$?
[ "$rc" -eq 1 ] || fail "bad-tally exited $rc"
printf '%s\n' "$out" | grep -qF "RECOUNT FAILED at tally" || fail "bad-tally output"

echo "5.d: bad-proof"
out="$(node $CLI fixtures/bundles/bad-proof.json 2>&1)" && rc=0 || rc=$?
[ "$rc" -eq 1 ] || fail "bad-proof exited $rc"
printf '%s\n' "$out" | grep -qF "RECOUNT FAILED at proofs" || fail "bad-proof output"

echo "5.d: missing file"
node $CLI /nonexistent.json >/dev/null 2>&1 && rc=0 || rc=$?
[ "$rc" -eq 2 ] || fail "missing file exited $rc"
echo "5.d gate passed"
