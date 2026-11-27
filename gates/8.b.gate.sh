#!/usr/bin/env bash
# Gate for task 8.b: accessibility and interface polish. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "8.b gate FAILED: $*" >&2; exit 1; }

echo "8.b: the twenty-two titles"
for t in \
  "8.b axe finds no violations on every route in light and dark" \
  "8.b the golden path works with the keyboard alone" \
  "8.b focus is never lost: after every route change and dialog close focus lands on a sensible element" \
  "8.b every interactive element on every route is at least 44 by 44 css pixels on the phone project" \
  "8.b every form control has an accessible name and every error is announced" \
  "8.b live regions announce sealing, cast, copied and result updates" \
  "8.b the page is usable at 200 percent zoom and at 320 px width with no horizontal scroll on every route" \
  "8.b reduced motion: no animation or transition longer than 0s runs on any route" \
  "8.b text contrast is at least 4.5 to 1 for body text on every route in both schemes" \
  "8.b headings are ordered and each route has one h1, a main landmark and a skip link" \
  "8.b forced colors mode keeps buttons, focus and result bars visible" \
  "8.b the poll question, results sentence and home statement are set in Newsreader" \
  "8.b labels are mono uppercase with 0.08em tracking" \
  "8.b only token colours are used on every route" \
  "8.b no gradients, glows or shadows beyond the one modal shadow" \
  "8.b the wallpaper layer is present at the specified opacity and never hurts contrast" \
  "8.b the header matches the site pattern: wordmark left, comma separated lowercase nav right" \
  "8.b the footer credits Max Isaacs with a link to maxisaacs.com" \
  "8.b primary actions are reachable with a thumb: in the bottom two thirds of the phone viewport on create, vote and manage" \
  "8.b long content is safe: a 280 character question and 20 options of 120 characters overflow nowhere" \
  "8.b empty, loading and error states exist for every data page and none shows a bare spinner" \
  "8.b results print as a clean table"; do
  grep -qF -- "$t" e2e/8.b-*.spec.ts || fail "title not found: $t"
done
if grep -nE "\.(skip|fixme|only)\b|manual check|toHaveScreenshot|toMatchSnapshot" e2e/8.b-*.ts; then fail "skip, fixme, only, a snapshot or a manual check in the 8.b specs"; fi
[ -f apps/web/src/styles/allowed-colors.json ] || fail "apps/web/src/styles/allowed-colors.json is missing"

echo "8.b: copy lint passes on the tree"
node scripts/lint-copy.mjs >/dev/null || fail "node scripts/lint-copy.mjs exits non-zero"

echo "8.b: copy lint bites on jargon outside the explainer pages"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf 'export const line = "Your nullifier was accepted";\n' > "$tmp/jargon.ts"
if node scripts/lint-copy.mjs "$tmp/jargon.ts" --as-route vote >/dev/null 2>&1; then fail "lint-copy accepted the word nullifier on the vote route"; fi
node scripts/lint-copy.mjs "$tmp/jargon.ts" --as-route how >/dev/null 2>&1 || fail "lint-copy refused the word nullifier on the how route"
printf 'export const line = "%s";\n' "$(printf 'word %.0s' $(seq 1 45))" > "$tmp/long.ts"
if node scripts/lint-copy.mjs "$tmp/long.ts" --as-route vote >/dev/null 2>&1; then fail "lint-copy accepted a string over 160 characters on the vote route"; fi
npx vitest run scripts/lint-copy.test.mjs >/dev/null 2>&1 || fail "scripts/lint-copy.test.mjs"

echo "8.b: colour literals only under apps/web/src/styles"
stray="$(grep -rnE "#[0-9a-fA-F]{6}\b" apps/web/src --include=*.tsx --include=*.css | grep -v "^apps/web/src/styles/" || true)"
[ -z "$stray" ] || { echo "$stray" >&2; fail "a six digit hex colour outside apps/web/src/styles"; }

echo "8.b gate ok"
