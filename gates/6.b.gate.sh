#!/usr/bin/env bash
# Gate for task 6.b: the log page. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "6.b gate FAILED: $*" >&2; exit 1; }
D=apps/web/src/routes/log
S=e2e/6.b-log.spec.ts

echo "6.b: titles"
for t in \
  "6.b the server key shown equals the well known key" \
  "6.b creating a poll adds a head entry that appears after refresh" \
  "6.b the page verifies the chain in the browser and says so" \
  "6.b a tampered log response is flagged with the bad position" \
  "6.b a checkpoint signed by another key is flagged" \
  "6.b find my poll highlights the right head and sends no request containing the poll id" \
  "6.b a pasted receipt from a real join is confirmed" \
  "6.b the log page shows no poll id and no question text" \
  "6.b log page has no axe violations, light and dark"; do
  grep -qF "$t" "$S" || fail "title not found: $t"
done

echo "6.b: no data-stub"
if grep -rn "data-stub" "$D"; then fail "data-stub still present"; fi

echo "6.b: verification calls"
n="$(grep -rnE "verifyChain|verifyCheckpoint" "$D" | wc -l)"
[ "$n" -ge 2 ] || fail "verifyChain and verifyCheckpoint must both be used in $D"

echo "6.b: copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy"
echo "6.b gate ok"
