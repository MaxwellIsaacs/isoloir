#!/usr/bin/env bash
# Gate for task 5.f: verify page and in-browser recount. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail() { echo "5.f gate FAILED: $*" >&2; exit 1; }
V=apps/web/src/routes/verify
R=apps/web/src/recount

echo "5.f: unit tests"
npx vitest run $V $R >/dev/null 2>&1 || fail "vitest on $V $R"

echo "5.f: unit test titles"
for t in "step ids all have plain word labels" "time estimate is monotone and never negative"; do
  grep -rqF -- "$t" $V $R || fail "unit title not found: $t"
done

echo "5.f: browser test titles"
while IFS= read -r t; do
  grep -qF -- "$t" e2e/5.f-verify.spec.ts || fail "e2e title not found: $t"
done <<'TITLES'
5.f REAL an honest bundle recounts in the browser and matches the signed result
5.f REAL a bundle with a swapped proof fails at the proofs step in plain words
5.f a bundle with a changed tally fails at the tally step
5.f a broken chain fails before any proof is checked
5.f a sealed bundle says results are not open yet
5.f progress counts proofs and the page stays responsive during the recount
5.f stop cancels the recount
5.f a stored receipt is confirmed with its position
5.f each receipt failure has its own message
5.f a pasted receipt is checked
5.f recount makes zero third party requests
5.f verify page has no axe violations in idle, running, passed and failed states
TITLES

echo "5.f: files"
for f in $R/recount.worker.ts $R/index.ts $V/index.tsx $V/copy.ts; do [ -f "$f" ] || fail "missing $f"; done

echo "5.f: no stub marker"
bad=$(grep -rn "data-stub" $V || true)
[ -z "$bad" ] || fail "data-stub left in place: $bad"

echo "5.f: one implementation of the check"
grep -rn "verifyBundle" $R >/dev/null || fail "recount does not call verifyBundle"
bad=$(grep -rnE "function (verifyChain|tally)\b" $R $V || true)
[ -z "$bad" ] || fail "second implementation of the library: $bad"

echo "5.f: no skipped or focused tests"
bad=$(grep -nE "\.(skip|fixme|only)\(" e2e/5.f-verify.spec.ts $V/*.test.ts || true)
[ -z "$bad" ] || fail "skipped test: $bad"

echo "5.f: interface copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy"
echo "5.f gate ok"
