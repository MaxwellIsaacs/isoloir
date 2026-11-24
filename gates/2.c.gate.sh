#!/usr/bin/env bash
# Gate for task 2.c: design system. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "2.c gate FAILED: $*" >&2; exit 1; }

echo "2.c: test titles are present"
for t in \
  "2.c styleguide renders every component" \
  "2.c computed fonts are Newsreader, Hanken Grotesk and Source Sans 3 and are loaded from this origin" \
  "2.c body background is #e7e3f5 and text is #15131c in light mode, swapped in dark mode" \
  "2.c every interactive element on the styleguide is at least 44 by 44 css pixels" \
  "2.c focus is visible on every interactive element" \
  "2.c styleguide has no axe violations" \
  "2.c reduced motion sets transition durations to zero" \
  "2.c sheet traps focus and escape returns focus to the opener" \
  "2.c no horizontal scroll at 320 px width"; do
  grep -qF "$t" e2e/2.c-design.spec.ts || fail "title not found in e2e/2.c-design.spec.ts: $t"
done
grep -qF "tokens match maxisaacs.com exactly" apps/web/src/styles/tokens.test.ts || fail "title not found in tokens.test.ts"

echo "2.c: token values"
for v in e7e3f5 15131c 6a57e6 6f6a82; do
  n="$(grep -c "$v" apps/web/src/styles/tokens.css || true)"
  [ "$n" -ge 1 ] || fail "$v not in tokens.css"
done

echo "2.c: no colour literals outside tokens"
if grep -rnE "#[0-9a-fA-F]{3,8}\b" apps/web/src/ui apps/web/src/routes/styleguide --include=*.css --include=*.tsx; then
  fail "colour literal in ui or styleguide"
fi

echo "2.c: no third-party URLs"
if grep -rnE "https?://" apps/web/src/styles apps/web/index.html; then fail "URL in styles or index.html"; fi
if grep -rnE "https?://" apps/web/src/ui | grep -v "https://maxisaacs.com"; then fail "URL other than https://maxisaacs.com in ui"; fi

echo "2.c: fonts and wallpaper"
n="$(ls apps/web/public/fonts/*.woff2 | wc -l)"
[ "$n" -ge 4 ] || fail "fewer than four woff2 files"
size="$(wc -c < apps/web/public/img/painting-wallpaper.jpeg)"
[ "$size" -le 204800 ] || fail "wallpaper is $size bytes, over 200 KB"
test -f apps/web/public/favicon.svg || fail "favicon.svg missing"

echo "2.c: no gradients, backdrop filters or glow shadows"
if grep -rnE "gradient\(|backdrop-filter|box-shadow: 0 0 [0-9]+px" apps/web/src/ui apps/web/src/styles | grep -v "/\* site modal shadow \*/"; then
  fail "banned visual effect"
fi
if grep -nE "gradient" apps/web/public/favicon.svg; then fail "gradient in favicon"; fi

echo "2.c: components are exported"
for c in Shell Button LinkButton Field TextInput TextArea OptionButton Checkbox RadioGroup Segmented Disclosure Label Stat Bar Stepper Notice Toast useToast CopyField QrCode Progress Sheet HashText PageHead Prose Empty Skeleton useDocumentTitle announce; do
  grep -qE "\b$c\b" apps/web/src/ui/index.ts || fail "ui/index.ts does not export $c"
done

echo "2.c: copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy fails on the tree"

echo "2.c gate passed"
