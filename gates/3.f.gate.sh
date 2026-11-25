#!/usr/bin/env bash
# Gate for task 3.f: the honest page. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.f gate FAILED: $*" >&2; exit 1; }
D=apps/web/src/routes/honest

echo "3.f: unit tests"
npx vitest run "$D" >/dev/null 2>&1 || fail "vitest $D"

echo "3.f: titles"
for t in \
  "every limit in spec section 0 has an entry" \
  "no limit text uses a banned word or a dash" \
  "3.f the page says it is not a blockchain and never claims to be one" \
  "3.f every limit is rendered with a heading and at least two sentences" \
  "3.f links to how, log and each how anchor are present" \
  "3.f reading order: one h1, headings in order, landmarks present" \
  "3.f honest page has no axe violations in light and dark" \
  "3.f line length stays under 75 characters on desktop and nothing overflows at 320 px"; do
  grep -rqF "$t" "$D" e2e/3.f-honest.spec.ts || fail "title not found: $t"
done
grep -rqF "What Sealed protects, and what it does not" "$D" || fail "page title missing"

echo "3.f: no data-stub"
if grep -rn "data-stub" "$D"; then fail "data-stub still present"; fi

echo "3.f: blockchain only in 'not a blockchain'"
n="$(grep -rnoi "blockchain" "$D" | wc -l)"
[ "$n" -ge 1 ] || fail "the page never says it is not a blockchain"
while IFS= read -r line; do
  grep -qi "not a blockchain" <<<"$line" || fail "blockchain outside 'not a blockchain': $line"
done < <(grep -rni "blockchain" "$D")

echo "3.f: no overclaiming"
if grep -rniE "anonymous(ly)? guaranteed|cannot be traced|impossible to|unbreakable|fully anonymous|100%" "$D"; then
  fail "overclaiming phrase found"
fi

echo "3.f: every limit id present"
for id in coercion per_browser network_correlation split_view organiser_controls_roll server_held_key browser_storage public_order; do
  grep -qF "id: '$id'" "$D/limits.ts" || fail "limit $id missing"
done

echo "3.f: copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy"
echo "3.f gate ok"
