#!/usr/bin/env bash
# Gate for task 5.c: close, unseal, tally, results, bundle, live events, deadlines.
# Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "5.c gate FAILED: $*" >&2; exit 1; }
S=packages/server/src

echo "5.c: test titles"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S/routes" "$S/services/lifecycle" --include='*.test.ts' || fail "missing test title: $t"
done <<'TITLES'
organiser mode: the server holds no seal key before close and cannot produce a tally
organiser close with the key appends close, unseal and tally in order
the tally entry equals an independent verifyBundle recount of the downloaded bundle
a wrong seal key is refused and nothing is appended
close without a key leaves the poll closed and sealed, unseal later completes it
automatic mode closes, unseals and tallies at the deadline tick
deadline in organiser mode closes but stays sealed
closing twice appends once
results before unsealing contain only status and counts
no endpoint returns per option numbers before unsealing
live poll results are available while open and update after each ballot
a crash between unseal and tally is repaired on start
close and unseal need the admin token
the bundle of a tallied poll passes verifyBundle and its checkpoint is the latest
events send state on connect and after a ballot, and never include option counts
the stream limit is enforced
TITLES

echo "5.c: counting is protocol's computeTally, not our own"
grep -rn "computeTally" "$S/services/lifecycle" --exclude='*.test.ts' >/dev/null || fail "no computeTally in services/lifecycle"
if grep -rnE "function (tally|countVotes)\b" "$S/services/lifecycle" "$S/routes/lifecycle.ts" "$S/routes/results.ts" "$S/routes/events.ts" --exclude='*.test.ts'; then
  fail "own counting code"
fi

echo "5.c: unit tests"
npx vitest run "$S/routes/lifecycle.test.ts" "$S/routes/results.test.ts" "$S/routes/events.test.ts" "$S/services/lifecycle" >/dev/null 2>&1 \
  || { npx vitest run "$S/routes/lifecycle.test.ts" "$S/routes/results.test.ts" "$S/routes/events.test.ts" "$S/services/lifecycle" 2>&1 | tail -40 >&2; fail "vitest"; }

echo "5.c: driver"
if [ ! -f packages/protocol/dist/bundle/index.js ] || [ ! -f packages/zk/dist/node.js ]; then
  echo "5.c: build output missing, running npm run build"
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi
out="$(npx tsx scripts/5.c-drive.mts 2>&1)" || { printf '%s\n' "$out" | tail -20 >&2; fail "scripts/5.c-drive.mts"; }
printf '%s\n' "$out" | grep -qF "5.c drive ok" || fail "driver did not report ok"
echo "5.c gate passed"
