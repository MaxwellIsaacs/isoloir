#!/usr/bin/env bash
# Gate for task 5.e: log read routes. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "5.e gate FAILED: $*" >&2; exit 1; }
R=packages/server/src/routes

echo "5.e: test titles"
for t in \
  "entries page through a log and every page chains onto the previous one" \
  "the checkpoint returned with a page is the latest and verifies under the server key" \
  "limit is capped at 500 and bad parameters are refused" \
  "from beyond the end returns an empty page with the checkpoint" \
  "a receipt from a join appended through the ledger can be checked against the entries with checkReceipt" \
  "etag changes after an append and if none match returns 304" \
  "unknown poll is 404"; do
  grep -rqF -- "$t" "$R/entries.test.ts" || fail "title not found: $t"
done
for t in \
  "the server log lists head entries for poll, close and tally" \
  "the server log response contains no poll id and no question text"; do
  grep -rqF -- "$t" "$R/log.test.ts" || fail "title not found: $t"
done

echo "5.e: unit tests"
npx vitest run "$R/entries.test.ts" "$R/log.test.ts" >/dev/null 2>&1 || fail "vitest on the route tests"

echo "5.e: driver"
npx tsx scripts/5.e-drive.mts || fail "scripts/5.e-drive.mts"
echo "5.e gate passed"
