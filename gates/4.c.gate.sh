#!/usr/bin/env bash
# Gate for task 4.c: the ballot page. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "4.c gate FAILED: $*" >&2; exit 1; }

echo "4.c: unit tests"
npx vitest run apps/web/src/routes/vote >/dev/null || fail "vitest apps/web/src/routes/vote"

echo "4.c: test titles are present"
for t in \
  "a choice made before the credential is ready is sent when it arrives" \
  "changing the choice in the undo window sends only the last one" \
  "undo returns to ready and sends nothing" \
  "every server error code maps to a state with copy" \
  "a stored credential is reused and a stored cast shows the cast state"; do
  grep -rqF "$t" apps/web/src/routes/vote || fail "unit title not found: $t"
done
for t in \
  "4.c REAL PROVER one tap casts a ballot whose request passes the CastBallotRequest schema" \
  "4.c REAL PROVER tapping before the proof is ready still needs only that one tap" \
  "4.c options are tappable within one second of load and are at least 44 px tall" \
  "4.c the secret and ballot key are in the vault before the join request is sent" \
  "4.c undo within the window sends nothing" \
  "4.c the ballot request carries ciphertext and no plaintext choice" \
  "4.c a return visit shows the cast state and sends no join and no ballot" \
  "4.c several choices and ranked use one cast button and keyboard reordering works" \
  "4.c a two question poll sends two answers in one ballot" \
  "4.c revote sends a revote request signed with the same ballot key" \
  "4.c invite token in the fragment is used for join and stripped from the url" \
  "4.c each failure state shows its own message" \
  "4.c duplicate nullifier is shown as already voted" \
  "4.c the ballot page has no axe violations in ready, sealing and cast states" \
  "4.c the page works by keyboard alone and announces the cast in a live region"; do
  grep -rqF "$t" e2e/4.c-vote.spec.ts || fail "e2e title not found: $t"
done

echo "4.c: no stub marker is left"
if grep -rn "data-stub" apps/web/src/routes/vote; then fail "data-stub is still in the vote route"; fi

echo "4.c: no jargon in the copy file"
if grep -rnE "zero.knowledge|merkle|nullifier|pedersen" -i apps/web/src/routes/vote/copy.ts; then fail "jargon in copy.ts"; fi

echo "4.c: exactly two tests use the real prover"
n="$(grep -c "REAL PROVER" e2e/4.c-vote.spec.ts || true)"
[ "$n" = "2" ] || fail "REAL PROVER appears $n times in e2e/4.c-vote.spec.ts, want 2"

echo "4.c: the test prover seam lives in one file"
seam="$(grep -rn "__SEALED_TEST_PROVER__" apps/web/src --include=*.ts --include=*.tsx -l | sort)"
[ "$seam" = "apps/web/src/routes/vote/prover-port.ts" ] || fail "__SEALED_TEST_PROVER__ found in: $seam"

echo "4.c: no skipped or focused tests"
if grep -nE "\.(skip|fixme|only)\(|toHaveScreenshot|toMatchSnapshot" e2e/4.c-vote.spec.ts apps/web/src/routes/vote/*.test.ts; then fail "skip, fixme, only or snapshot"; fi

echo "4.c: copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy"

echo "4.c gate ok"
