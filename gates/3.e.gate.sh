#!/usr/bin/env bash
# Gate for task 3.e: results page. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail() { echo "3.e gate FAILED: $*" >&2; exit 1; }
D=apps/web/src/routes/results

echo "3.e: unit tests"
npx vitest run $D || fail "vitest"

echo "3.e: unit test titles present"
while IFS= read -r t; do
  grep -rqF -- "$t" $D --include=*.test.ts --include=*.test.tsx || fail "missing unit test title: $t"
done <<'TITLES'
largest remainder percentages always sum to 100 when there are counted ballots
options are ordered by count then by original order
TITLES

echo "3.e: browser test titles present"
while IFS= read -r t; do
  grep -qF -- "$t" e2e/3.e-results.spec.ts || fail "missing e2e test title: $t"
done <<'TITLES'
3.e a sealed poll shows the ballot count and no option counts anywhere in the dom
3.e an unsealed single choice poll states the winner in a sentence and draws ordered bars
3.e bar widths are proportional to counts
3.e the accessible table carries the same numbers as the bars
3.e a tie names every tied option and marks none as the single winner
3.e a ranked poll steps through its rounds
3.e a multi question poll shows every question in order
3.e the verified block shows key id, log size and head and links to recount and bundle
3.e live mode updates the count after a state event without a reload
3.e spoiled ballots and turnout are stated in words
3.e not found and offline have their own messages and a way forward
3.e results page has no axe violations in sealed and unsealed states, light and dark
3.e no layout shift between skeleton and results
3.e nothing overflows at 320 px with 20 options of 120 characters
TITLES

echo "3.e: files"
for f in index.tsx copy.ts percent.ts results.css; do [ -f "$D/$f" ] || fail "missing $D/$f"; done

echo "3.e: no stub marker"
bad=$(grep -rn "data-stub" $D || true)
[ -z "$bad" ] || fail "data-stub left in place: $bad"

echo "3.e: bars are html and css, tokens only"
bad=$(grep -rnE "#[0-9a-fA-F]{6}\b|<canvas|<svg" $D || true)
[ -z "$bad" ] || fail "hex colour, canvas or svg: $bad"

echo "3.e: no skipped or focused tests"
bad=$(grep -nE "\.(skip|fixme|only)\(" e2e/3.e-results.spec.ts $D/*.test.ts || true)
[ -z "$bad" ] || fail "skipped test: $bad"

echo "3.e: interface copy lint"
node scripts/lint-copy.mjs || fail "lint-copy"
echo "3.e gate ok"
