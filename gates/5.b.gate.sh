#!/usr/bin/env bash
# Gate for task 5.b: ballot intake, fail closed. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
S=packages/server/src

fail() { echo "5.b gate FAILED: $*" >&2; exit 1; }

echo "5.b: required test titles are present"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S/routes/ballots.test.ts" "$S/services/ballots" || fail "missing test title: $t"
done <<'TITLES'
a real ballot is accepted and its receipt verifies
garbage proof bytes of the right length are refused with invalid_proof and nothing is written
a valid proof presented with another ballot key is refused
a valid proof presented for another poll is refused
a valid proof with a changed nullifier is refused
a root that was never a root of this poll is refused with unknown_root
an old root from before later joins is still accepted
the same nullifier twice is refused with duplicate_nullifier
two identical valid ballots sent at once produce exactly one entry
a ballot with a bad signature is refused before the verifier is called
when the verifier throws the answer is 503 verifier_unavailable and the log is unchanged
a verifier that returns a truthy non boolean is not accepted
a ballot to a closed poll is refused with closed
a ballot after the closing minute is refused even before the close entry exists
oversized and malformed bodies are refused with bad_request without calling the verifier
twenty valid ballots sent concurrently are all accepted and other polls stay responsive
revote is accepted only when allowed and only under the original ballot key
intake has exactly one append call and it follows the verifier check
TITLES

echo "5.b: append count and forbidden words"
n=$(grep -c "ledger.append" "$S/services/ballots/intake.ts" || true)
[ "$n" -ge 1 ] && [ "$n" -le 2 ] || fail "intake.ts has $n ledger.append lines, want 1 or 2"
hits=$(grep -rnEi "skip|bypass|stub|NODE_ENV|process\.env" "$S/services/ballots" "$S/routes/ballots.ts" --include=*.ts --exclude='*.test.ts' || true)
[ -z "$hits" ] || fail "forbidden words in intake: $hits"
grep -q "verdict !== true" "$S/services/ballots/intake.ts" || fail "the verifier result is not compared with true"

echo "5.b: driver (garbage proof refused, real ballot accepted)"
npx tsx scripts/5.b-drive.mts || fail "driver"

echo "5.b gate passed"
