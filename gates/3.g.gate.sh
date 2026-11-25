#!/usr/bin/env bash
# Gate for task 3.g: how-it-works walkthrough. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.g gate FAILED: $*" >&2; exit 1; }
how=apps/web/src/routes/how

echo "3.g: unit and e2e titles are present"
for t in \
  "model tree root changes when a leaf changes" \
  "model nullifier is stable per secret and scope and differs across polls" \
  "model ciphertext length is equal for every choice" \
  "tampering with an entry breaks every later link" \
  "model recount passes clean and fails after tampering"; do
  grep -rqF "$t" "$how" || fail "unit title not found: $t"
done
for t in \
  "3.g all six steps exist with their fixed ids and can be reached by hash link" \
  "3.g making a secret shows a commitment and highlights a leaf" \
  "3.g voting twice shows the same nullifier refused" \
  "3.g choosing an option shows ciphertext and equal lengths for two choices" \
  "3.g tampering marks later entries as not matching and the recount fails at the chain" \
  "3.g a clean run ends with 8 ballots, recount matches" \
  "3.g the whole walkthrough works by keyboard alone" \
  "3.g the page loads no wasm and no worker" \
  "3.g how page has no axe violations at every step, " \
  "3.g reduced motion: no animation runs"; do
  grep -qF "$t" e2e/3.g-how.spec.ts || fail "e2e title not found: $t"
done

echo "3.g: unit tests"
npx vitest run "$how" >/dev/null || fail "vitest apps/web/src/routes/how"

echo "3.g: no stub marker, no prover, no worker"
if grep -rn "data-stub" "$how"; then fail "data-stub in how route"; fi
if grep -rnE "@aztec/bb|@noir-lang|new Worker" "$how"; then fail "prover or worker reference in how route"; fi

echo "3.g: the model says it uses SHA-256 where the real system uses Pedersen"
grep -i "pedersen" "$how/copy.ts" | grep -q "SHA-256" || fail "copy.ts lacks the SHA-256 and Pedersen sentence"

echo "3.g: the six fixed ids"
for id in join prove seal log count recount; do
  grep -q "id: '$id'" "$how/copy.ts" || fail "step id $id missing"
done

echo "3.g: copy lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy"

echo "3.g gate ok"
