#!/usr/bin/env bash
# Gate for task 3.d: home and create form. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.d gate FAILED: $*" >&2; exit 1; }
create=apps/web/src/routes/create
home=apps/web/src/routes/home

echo "3.d: unit tests"
npx vitest run "$create" "$home" || fail "vitest"

echo "3.d: unit test titles"
while IFS= read -r title; do
  grep -rqF -- "$title" "$create" || fail "missing unit test title: $title"
done <<'TITLES'
buildCreateRequest produces a schema valid default poll
buildCreateRequest sends seal_sk only for live results or automatic opening
buildCreateRequest makes one 128 bit invite token per invite and sends only hashes
the admin secret never appears in the request
TITLES

echo "3.d: e2e test titles"
while IFS= read -r title; do
  grep -qF -- "$title" e2e/3.d-create.spec.ts || fail "missing e2e test title: $title"
done <<'TITLES'
3.d a default poll is created in under 10 seconds with at most 4 interactions after typing
3.d the create request passes the CreatePollRequest schema and carries no admin secret
3.d question and two options are visible without scrolling on the phone project
3.d pasting three lines into an option makes three options
3.d enter in the last option adds and focuses a new option
3.d more options: ranked, two questions, invite 5, live results all reach the request
3.d a closing time with automatic opening sends seal_sk and shows the server holds the key text
3.d the admin secret is in the vault before navigation and in the manage url fragment
3.d rate limited and offline errors keep the typed form and say what to do
3.d a reload restores the draft
3.d home and new have no axe violations and work by keyboard alone
TITLES

echo "3.d: no stub markers"
hits="$(grep -rn "data-stub" "$home" "$create" || true)"
[ -z "$hits" ] || fail "data-stub left behind: $hits"

echo "3.d: no hex colours"
hits="$(grep -rnE "#[0-9a-fA-F]{6}\b" "$home" "$create" || true)"
[ -z "$hits" ] || fail "hex colours (use tokens): $hits"

echo "3.d: no skipped tests"
hits="$(grep -nE "\.(skip|fixme|only)\b" e2e/3.d-create.spec.ts || true)"
[ -z "$hits" ] || fail "skipped tests: $hits"

echo "3.d: copy lint"
node scripts/lint-copy.mjs || fail "copy lint"
echo "3.d gate OK"
