#!/usr/bin/env bash
# Gate for task 7.a: integration. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "7.a gate FAILED: $*" >&2; exit 1; }

echo "7.a: the thirteen titles"
for t in \
  "7.a golden path on a phone: create in under 10 seconds, share link, three people vote with one tap each, organiser closes, results are right, recount matches" \
  "7.a a voter who returns sees their sealed ballot and cannot vote twice" \
  "7.a the same browser clearing its vault and voting again is refused only by the roll rules, and a replayed ballot request is refused with duplicate_nullifier" \
  "7.a invite poll: each invite link votes once, a reused invite is refused, a link without an invite cannot join" \
  "7.a live poll: the results page updates over events while a second voter votes" \
  "7.a deadline poll with automatic opening closes and shows results without the organiser" \
  "7.a organiser mode after a deadline: closed and sealed until the organiser opens results" \
  "7.a ranked and multi question poll: ballots with two answers are tallied per question" \
  "7.a revote: a changed vote counts once and the last choice wins" \
  "7.a the server restarts mid poll and nothing is lost: roll, ballots, receipts and the key id are the same" \
  "7.a a ballot sent while the server is down is kept and sent when it returns" \
  "7.a share previews: the poll page html carries the question and the og image is a png" \
  "7.a every page of the site is reachable from the header or footer and has exactly one h1"; do
  grep -qF -- "$t" e2e/7.a-*.spec.ts || fail "title not found: $t"
done
# The browser specs may not be skipped, focused or marked as manual checks.
if grep -nE "\.(skip|fixme|only)\b|manual check" e2e/7.a-*.spec.ts e2e/7.a-helpers.ts; then fail "skip, fixme, only or manual check in the 7.a specs"; fi

echo "7.a: no duplicated crypto or tally shapes, no dead stubs"
I=packages/protocol/src/crypto/internal.ts
if [ -e "$I" ]; then
  n="$(grep -c "createHash\|function H(" "$I" || true)"
  [ "$n" -eq 0 ] || fail "$I still holds its own hashing"
fi
if grep -nE "^\s*(export )?(interface|const [A-Z][A-Za-z]* = z\.)" packages/protocol/src/tally/types.ts; then fail "tally/types.ts still declares its own shapes"; fi
if grep -rn "export const MODULE" packages/protocol/src; then fail "a MODULE stub constant is still exported"; fi
stubs="$(grep -rln "data-stub" apps/web/src/routes --include=*.tsx || true)"
for f in $stubs; do
  case "$f" in
    apps/web/src/routes/prover-dev/*|apps/web/src/routes/styleguide/*) ;;
    *) fail "data-stub left in $f" ;;
  esac
done
# One receipt wording module, used by the verify page and the log page.
[ -f apps/web/src/ui/receipt-copy.ts ] || fail "apps/web/src/ui/receipt-copy.ts is missing"
grep -q "receipt-copy" apps/web/src/routes/verify/copy.ts || fail "verify copy does not use the shared receipt wording"
grep -q "receipt-copy" apps/web/src/routes/log/copy.ts || fail "log copy does not use the shared receipt wording"

echo "7.a: footer key id and the mock default"
grep -q "sealed-key.json" apps/web/src/ui/shell.tsx || fail "Shell does not read the server key"
grep -q "sealed-key.json" e2e/fixtures.ts || fail "mockApi has no default answer for the key document"

echo "7.a: the test clock stays out of the acceptance path"
files="$(grep -rnE "SEALED_ALLOW_TEST_CLOCK" packages/server/src --include=*.ts -l | sort | tr '\n' ' ')"
for f in $files; do
  case "$f" in
    packages/server/src/config.ts|packages/server/src/clock.ts) ;;
    *) fail "SEALED_ALLOW_TEST_CLOCK is named in $f" ;;
  esac
done
if grep -rnE "SEALED_CLOCK_OFFSET_MS|clockOffset|offsetClock|SEALED_ALLOW_TEST_CLOCK" packages/server/src/services/ballots packages/server/src/verifier; then
  fail "the clock offset is used under services/ballots or verifier"
fi
grep -q "SEALED_ALLOW_TEST_CLOCK" packages/server/src/config.ts || fail "config.ts does not gate the offset on SEALED_ALLOW_TEST_CLOCK"

echo "7.a: build output"
if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ] || [ ! -f packages/recount/dist/cli.js ]; then
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi

echo "7.a: the test clock is off unless allowed"
npx vitest run packages/server/src/clock.test.ts >/dev/null 2>&1 || fail "clock.test.ts"

echo "7.a: the demo runs a whole poll"
out="$(mktemp)"
trap 'rm -f "$out"' EXIT
npx tsx scripts/demo.mts >"$out" 2>&1 || { cat "$out" >&2; fail "scripts/demo.mts exited non-zero"; }
grep -q "recount ok" "$out" || { cat "$out" >&2; fail "demo output lacks 'recount ok'"; }
grep -q "counted 3" "$out" || { cat "$out" >&2; fail "demo output lacks 'counted 3'"; }
grep -q '"demo": "tsx scripts/demo.mts"' package.json || fail "package.json has no demo script"

echo "7.a gate ok"
