#!/usr/bin/env bash
# Gate for task 4.b: bundle verification library and real fixture bundles.
# Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"

fail() { echo "4.b gate FAILED: $*" >&2; exit 1; }
DIR=packages/protocol/src/bundle

echo "4.b: fixture files and size"
n="$(ls fixtures/bundles/*.json | wc -l)"
[ "$n" -ge 13 ] || fail "only $n fixture files"
kb="$(du -sk fixtures | cut -f1)"
[ "$kb" -le 2048 ] || fail "fixtures use ${kb} KB"
for f in single-5 ranked-4 revote-3 sealed-2 bad-chain bad-checkpoint bad-proof dup-nullifier bad-root bad-tally bad-sig dropped-ballot; do
  [ -f "fixtures/bundles/$f.json" ] || fail "missing fixtures/bundles/$f.json"
done
[ -f fixtures/bundles/manifest.json ] || fail "missing manifest.json"

echo "4.b: test titles"
for t in \
  "the honest single choice bundle verifies and the recount equals the signed tally" \
  "the ranked bundle verifies and reports its rounds" \
  "the revote bundle counts the last vote only" \
  "a sealed bundle verifies everything except decrypt and tally and says so" \
  "each tampered fixture fails at its named step" \
  "a ballot that uses a root from the future is refused" \
  "a wrong seal key is refused at seal_key" \
  "expectedServerPk mismatch fails at checkpoint" \
  "verifyBundle returns a failed report for arbitrary json instead of throwing" \
  "computeTally spoils a ballot that decrypts to an out of range answer" \
  "progress is reported once per proof" \
  "protocol package does not import the zk package"; do
  grep -rqF -- "$t" "$DIR" || fail "title not found: $t"
done

echo "4.b: protocol sources do not import the zk package"
if grep -rn "@sealed/zk" packages/protocol/src --include=*.ts --exclude='*.test.ts'; then
  fail "@sealed/zk imported by the protocol package"
fi

if [ ! -f packages/protocol/dist/bundle/index.js ] || [ ! -f packages/zk/dist/node.js ]; then
  echo "4.b: build output missing, running npm run build"
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi

echo "4.b: unit tests"
npx vitest run "$DIR" >/dev/null 2>&1 || fail "vitest on $DIR"

echo "4.b: fixtures match a rebuild"
node scripts/make-fixtures.mjs --check >/dev/null 2>&1 || fail "make-fixtures --check"

echo "4.b: bad-tally fails at tally with a real engine"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/check.mts" <<TS
import { readFileSync } from 'node:fs';
import { verifyBundle } from '$ROOT/packages/protocol/src/bundle/index.ts';
import { createZk, MerkleTree, CIRCUIT } from '$ROOT/packages/zk/src/node.ts';

const zk = await createZk({ threads: 2 });
try {
  const engine = {
    verifyProof: (p: Uint8Array, pub: { root: string; scope: string; nullifier: string; signal: string }) => zk.verify(p, pub),
    rootsOf: async (c: string[]) => (await MerkleTree.fromLeaves(zk, c)).roots,
    circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
  };
  const bundle = JSON.parse(readFileSync('$ROOT/fixtures/bundles/bad-tally.json', 'utf8'));
  const r = await verifyBundle(bundle, engine);
  if (r.ok !== false) throw new Error('bad-tally verified');
  const last = r.steps[r.steps.length - 1];
  if (!last || last.id !== 'tally' || last.ok) throw new Error('last step is ' + JSON.stringify(last));
  console.log('ok');
} finally {
  await zk.destroy();
}
TS
npx tsx "$tmp/check.mts" 2>&1 | grep -v "Generated proof" | grep -qx ok || fail "tsx bad-tally check"
echo "4.b gate passed"
