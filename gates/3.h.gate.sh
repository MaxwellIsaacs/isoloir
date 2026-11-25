#!/usr/bin/env bash
# Gate for task 3.h: organiser page. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.h gate FAILED: $*" >&2; exit 1; }
ROUTE=apps/web/src/routes/manage

echo "3.h: unit test titles are present"
for t in \
  "invite links are built from vault tokens and matched to joined state by hash" \
  "organiser file round-trips"; do
  grep -rqF "$t" "$ROUTE" || fail "title not found under $ROUTE: $t"
done

echo "3.h: browser test titles are present"
for t in \
  "3.h the voter link is selected and copyable on arrival and the fragment is stripped from the url" \
  "3.h the admin token is sent as a bearer header and the admin secret is never sent" \
  "3.h the qr code encodes the voter link" \
  "3.h share uses navigator.share when present and copy otherwise" \
  "3.h invite polls list one link per invite with labels and joined state" \
  "3.h labels are stored in the vault only and never sent" \
  "3.h closing in organiser mode sends seal_sk and lands on a link to results" \
  "3.h closing in automatic and live modes sends no seal_sk" \
  "3.h a closed sealed poll offers open results" \
  "3.h turnout updates from a state event and shows no option counts" \
  "3.h without a key the page explains itself and restores from an organiser file" \
  "3.h a wrong key shows its own message" \
  "3.h manage page has no axe violations and the confirm sheet traps focus" \
  "3.h the share block fits the first screen on the phone project"; do
  grep -rqF "$t" e2e/3.h-manage.spec.ts || fail "title not found in e2e/3.h-manage.spec.ts: $t"
done

echo "3.h: no test is skipped or focused"
if grep -nE "\.(skip|fixme|only)\b" e2e/3.h-manage.spec.ts; then fail "skip, fixme or only in the spec"; fi

echo "3.h: no stub marker left"
if grep -rn "data-stub" "$ROUTE"; then fail "data-stub still in the route"; fi

echo "3.h: no colour literals"
if grep -rnE "#[0-9a-fA-F]{6}\b" "$ROUTE"; then fail "colour literal in the route"; fi

echo "3.h: the route keeps its copy in copy.ts and uses the ui components"
[ -f "$ROUTE/copy.ts" ] || fail "copy.ts missing"
for c in CopyField QrCode Stat Sheet Notice; do
  grep -q "$c" "$ROUTE/index.tsx" || fail "$c not used in index.tsx"
done

echo "3.h: interface copy lint"
node scripts/lint-copy.mjs || fail "lint-copy"

echo "3.h: unit tests"
npx vitest run apps/web/src/routes/manage || fail "vitest"

echo "3.h gate passed"
