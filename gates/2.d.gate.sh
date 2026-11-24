#!/usr/bin/env bash
# Gate for task 2.d: crypto module. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "2.d gate FAILED: $*" >&2; exit 1; }
dir=packages/protocol/src/crypto

echo "2.d: unit tests"
npx vitest run "$dir" || fail "vitest"

echo "2.d: test titles"
while IFS= read -r title; do
  grep -rqF -- "$title" "$dir" || fail "missing test title: $title"
done <<'TITLES'
H and toField match the fixed vectors
deriveAdmin is deterministic, differs per poll id, and token, seal key and hash are unrelated
seal then open round-trips and ciphertext length is identical for every single choice
open rejects a flipped byte, a truncated ciphertext and a wrong key with SpoiledBallot
two seals of the same plaintext differ
ballot signature verifies, and fails for another poll id, another ciphertext, another key
verifyBallotSig returns false for malformed keys and signatures without throwing
decodeAnswers rejects non-canonical json, floats, duplicates in arrays and wrong version
signalOf is below the BN254 modulus for 1000 random keys
no node or webcrypto imports in the crypto module
TITLES

echo "2.d: no node or webcrypto in non-test sources"
hits="$(grep -rnE "node:|crypto\.subtle|Math\.random" "$dir" --include=*.ts --exclude='*.test.ts' || true)"
[ -z "$hits" ] || fail "forbidden references: $hits"

echo "2.d: exports and padded length"
tmp="$(mktemp -d)"
cat > "$tmp/check.ts" <<TS
import * as c from '$PWD/$dir/index.ts';
const names = ['deriveAdmin','newAdminSecret','newVoterSecret','newBallotKey','signalOf','newInviteToken','inviteHash','encodeAnswers','decodeAnswers','seal','open','sealPkOf','signBallot','verifyBallotSig','signCheckpointDigest','verifyCheckpointDigest','newServerKey'];
for (const n of names) if (typeof (c as any)[n] !== 'function') throw new Error('missing export ' + n);
if (typeof c.SpoiledBallot !== 'function') throw new Error('missing SpoiledBallot');
const { sealPk } = c.deriveAdmin(c.newAdminSecret(), 'p');
if (c.seal(c.encodeAnswers([0]), sealPk).length !== c.seal(c.encodeAnswers([19]), sealPk).length) throw new Error('length differs');
TS
npx tsx "$tmp/check.ts" || fail "exports or length check"
echo "2.d gate OK"
