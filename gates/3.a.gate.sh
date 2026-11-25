#!/usr/bin/env bash
# Gate for task 3.a: the log library (entries, hash chain, checkpoints, receipts).
# Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.a gate FAILED: $*" >&2; exit 1; }
DIR=packages/protocol/src/log

echo "3.a: unit tests"
npx vitest run "$DIR" >/dev/null 2>&1 || fail "vitest on $DIR"

echo "3.a: test titles"
for t in \
  "entry hash is sha256 of the canonical form and changes with any field" \
  "verifyChain accepts a built chain and pinpoints a changed body, a changed prev and a removed entry" \
  "a checkpoint verifies under the server key and fails under another key or after any field changes" \
  "checkpoint time is rounded down to the hour" \
  "receipt check passes for the honest log" \
  "receipt check reports entry_changed when the entry at that seq was replaced" \
  "receipt check reports log_rewritten when history before the receipt differs" \
  "receipt check reports log_shrank when the latest checkpoint is smaller than the receipt" \
  "consistency holds for a prefix and fails for a fork" \
  "structureErrors flags each rule" \
  "no entry type has a timestamp finer than a minute"; do
  grep -rqF -- "$t" "$DIR" || fail "title not found: $t"
done

echo "3.a: no node: imports or Date.now() in the log library"
if grep -rnE "from ['\"]node:|Date\.now\(\)" "$DIR" --include=*.ts --exclude=*.test.ts; then
  fail "node: import or Date.now() in log"
fi

echo "3.a: tsx round trip"
mkdir -p node_modules/.cache
cat > node_modules/.cache/sealed-3a-gate.mts <<'TS'
import { makeEntry, verifyChain, signCheckpoint, verifyCheckpoint } from '../../packages/protocol/src/log/index.ts';
import { newServerKey } from '../../packages/protocol/src/crypto/index.ts';
import { sha256, toHex } from '../../packages/protocol/src/core/index.ts';

const h = (c: string) => c.repeat(64);
const field = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const poll = makeEntry(null, 'poll', {
  v: 1, poll_id: '0123456789abcdef',
  def: { questions: [{ kind: 'single', prompt: 'Q', options: ['a', 'b'] }], eligibility: 'link', max_voters: 500, results: 'sealed', unseal: 'organiser', revote: false },
  seal_pk: 'AAAA', admin_hash: h('c'), created: '2026-01-01T12:00Z', key_id: '0123456789abcdef',
  circuit: { noir: '1', bb: '5', bytecode_sha256: h('d'), vk_sha256: h('e') },
});
const j1 = makeEntry(poll, 'join', { commitment: field(1) });
const j2 = makeEntry(j1, 'join', { commitment: field(2) });
const chain = [poll, j1, j2];
const key = newServerKey();
const cp = signCheckpoint(key.sk, toHex(sha256(key.pk)).slice(0, 16), poll.body.poll_id, 3, j2.hash, new Date());
const ok = verifyChain(chain);
if (!ok.ok || ok.head !== j2.hash || ok.size !== 3) throw new Error('chain should verify');
if (!verifyCheckpoint(cp, key.pk)) throw new Error('checkpoint should verify');
const bad = structuredClone(chain);
const c = bad[1]!.body.commitment;
bad[1]!.body.commitment = c.slice(0, -1) + (c.endsWith('0') ? '1' : '0');
const r = verifyChain(bad);
if (r.ok || r.at !== 1) throw new Error('flipped body should fail at 1: ' + JSON.stringify(r));
console.log('ok');
TS
npx tsx node_modules/.cache/sealed-3a-gate.mts || fail "tsx round trip"
echo "3.a gate passed"
