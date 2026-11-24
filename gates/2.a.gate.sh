#!/usr/bin/env bash
# Gate for task 2.a: protocol core, testing factories, web api client and vault, tsconfig repair.
# Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "2.a gate FAILED: $*" >&2; exit 1; }

echo "2.a: unit tests"
npx vitest run packages/protocol/src/core packages/protocol/src/testing apps/web/src/lib >/dev/null 2>&1 || fail "vitest on core, testing, web lib"

echo "2.a: test titles"
for t in \
  "canonical sorts keys, rejects floats and undefined, and is stable across key order" \
  "toField always yields a value below the BN254 modulus" \
  "scopeOf is deterministic and differs per poll id" \
  "newPollId yields 16 lowercase crockford characters and no collisions in 100000 draws" \
  "PollDef schema enforces every limit of spec 6.5" \
  "every error code maps to the status in the spec" \
  "api client parses success and maps error bodies to SealedError" \
  "vault round-trips each kind and treats corrupt values as absent" \
  "testing factories are not imported by production code"; do
  grep -rqF -- "$t" packages/protocol/src/core packages/protocol/src/testing apps/web/src/lib || fail "title not found: $t"
done

echo "2.a: no node: imports in core or testing"
if grep -rnE "from ['\"]node:|require\(" packages/protocol/src/core packages/protocol/src/testing --include=*.ts --exclude=*.test.ts; then
  fail "node: import or require in core/testing"
fi

echo "2.a: core exports"
cat > /tmp/sealed-2a-gate.mts <<'JS'
import * as core from '@sealed/protocol/core';
const names = [
  'Question', 'PollDef', 'PollStatus', 'Ballot', 'Revote', 'Checkpoint', 'Receipt', 'LogEntry', 'Tally', 'TallyQuestion', 'Bundle',
  'CreatePollRequest', 'CreatePollResponse', 'GetPollResponse', 'RollResponse', 'JoinRequest', 'JoinResponse', 'CastBallotRequest',
  'CastBallotResponse', 'RevoteRequest', 'CloseRequest', 'LifecycleResponse', 'UnsealRequest', 'AdminResponse', 'ResultsResponse',
  'EntriesResponse', 'HealthResponse', 'ServerKeyResponse', 'EventsState',
  'toHex', 'fromHex', 'toB64u', 'fromB64u', 'utf8', 'concat', 'equalBytes', 'randomBytes', 'canonical', 'canonicalBytes',
  'sha256', 'H', 'toField', 'isFieldHex', 'fieldToBytes', 'bytesToField', 'BN254_R', 'isBelowModulus',
  'newPollId', 'isPollId', 'scopeOf', 'pollIdDigest', 'keyIdOf', 'minuteStamp', 'hourStamp',
  'ERROR_CODES', 'SealedError', 'errorBody', 'api', 'page',
];
const c = core as Record<string, unknown>;
for (const n of names) if (c[n] === undefined) { console.error('missing export ' + n); process.exit(1); }
for (const n of ['polls', 'log', 'health', 'serverKey', 'poll', 'roll', 'join', 'ballots', 'revotes', 'close', 'unseal', 'admin', 'results', 'entries', 'bundle', 'events']) {
  if ((c.api as Record<string, unknown>)[n] === undefined) { console.error('missing api.' + n); process.exit(1); }
}
for (const n of ['vote', 'results', 'manage', 'verify', 'invite']) {
  if ((c.page as Record<string, unknown>)[n] === undefined) { console.error('missing page.' + n); process.exit(1); }
}
const s = core.scopeOf('0123456789abcdef');
if (typeof s !== 'string' || s.length !== 66 || !s.startsWith('0x') || s.slice(2, 4) !== '00') { console.error('bad scope ' + s); process.exit(1); }
if (core.ERROR_CODES.duplicate_nullifier !== 409 || core.ERROR_CODES.closed !== 410) { console.error('bad error codes'); process.exit(1); }
JS
if [ ! -f packages/protocol/dist/core/index.js ]; then npm run build >/dev/null || fail "npm run build"; fi
mkdir -p node_modules/.cache
cp /tmp/sealed-2a-gate.mts node_modules/.cache/sealed-2a-gate.mts
npx tsx node_modules/.cache/sealed-2a-gate.mts || fail "core exports or scopeOf/ERROR_CODES check"
rm -f node_modules/.cache/sealed-2a-gate.mts

echo "2.a: type-check projects"
if grep -n '"references"' tsconfig.json; then fail "tsconfig.json still has references"; fi
if grep -n '"composite": true' tsconfig.web.json; then fail "tsconfig.web.json is still composite"; fi
npx tsc -p tsconfig.json --noEmit || fail "tsc -p tsconfig.json"
npx tsc -p tsconfig.web.json --noEmit || fail "tsc -p tsconfig.web.json"

echo "2.a: e2e/1.a-skeleton.spec.ts is tolerant"
for t in \
  "1.a every route renders its stub inside the shell" \
  "1.a unknown path renders the not-found route" \
  "1.a api health answers and unknown api path is a json 404" \
  "1.a responses carry COOP and COEP and crossOriginIsolated is true in the page" \
  "1.a a request to a third-party origin fails the test" \
  "1.a mockApi answers from a handler map and the server fixture restarts on the same origin and data dir"; do
  grep -qF -- "$t" e2e/1.a-skeleton.spec.ts || fail "skeleton title not found: $t"
done
if grep -nF "verifier: 'stub'" e2e/1.a-skeleton.spec.ts; then fail "skeleton spec still demands the stub health body"; fi
if grep -nF '[data-stub="home"]' e2e/1.a-skeleton.spec.ts; then fail "skeleton spec still demands the home stub"; fi
grep -qF "consoleErrorAllow" e2e/1.a-skeleton.spec.ts || fail "consoleErrorAllow missing"
grep -qF "[data-stub]:not(" e2e/1.a-skeleton.spec.ts || fail "[data-stub]:not( missing"

echo "2.a gate passed"
