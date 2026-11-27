#!/usr/bin/env bash
# Gate for task 5.a: create poll, read poll, roll, join, invites. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
S=packages/server/src

fail() { echo "5.a gate FAILED: $*" >&2; exit 1; }

TMP="$(mktemp -d)"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "5.a: test titles"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S/routes" "$S/services/polls" --include='*.test.ts' || fail "missing test title: $t"
done <<'TITLES'
a default poll is created and entry 0 carries the definition, seal key, admin hash and circuit hashes
create rejects every out of limit definition with bad_request
seal_sk is required for live and automatic polls, refused otherwise, and must match seal_pk
a live poll has its unseal entry at seq 1 and get poll returns the public seal key
get poll never returns admin_hash, invite hashes or an escrowed key
a duplicate poll id is refused
join appends a join entry and returns a receipt that verifies under the server key
the roll returns every commitment in order and its root equals a rebuilt tree
the roll endpoint takes no index and there is no path endpoint
joining a full roll is refused
a commitment at or above the modulus, or zero, is refused
invite poll: a valid token joins once, the second use is invite_used, an unknown token is invite_required
invite tokens are 128 bits: 10000 guesses of 16 random bytes never join
eleven joins to one poll from one client within an hour hit the per poll limit
admin needs the right bearer token and reports joined invites
joining a closed poll is refused with closed
concurrent joins get distinct consecutive indexes
TITLES

echo "5.a: no passphrase and no path endpoint in the source"
if grep -rnE "passphrase|/path/" "$S/routes/polls.ts" "$S/routes/roll.ts" "$S/services/polls" --include=*.ts --exclude=*.test.ts; then
  fail "passphrase or /path/ found in source"
fi

echo "5.a: unit tests"
if ! npx vitest run "$S/routes/polls.test.ts" "$S/routes/roll.test.ts" "$S/services/polls" >"$TMP/vitest.log" 2>&1; then
  tail -40 "$TMP/vitest.log" >&2
  fail "vitest"
fi

if [ ! -f packages/server/dist/main.js ] || [ ! -f packages/protocol/dist/core/index.js ] || [ ! -f packages/zk/dist/node.js ]; then
  echo "5.a: build output missing, running npm run build"
  npm run build >"$TMP/build.log" 2>&1 || { tail -30 "$TMP/build.log" >&2; fail "npm run build"; }
fi

echo "5.a: generating bodies"
npx tsx scripts/5.a-gen.ts "$TMP" || fail "scripts/5.a-gen.ts"
ID="$(cat "$TMP/poll-id.txt")"

PORT="$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
SEALED_PORT="$PORT" SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$TMP/data" node packages/server/dist/main.js >/dev/null 2>"$TMP/server.log" &
SERVER_PID=$!
B="http://127.0.0.1:$PORT"
up=0
for _ in $(seq 1 240); do
  if curl -fsS "$B/api/health" >/dev/null 2>&1; then up=1; break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 0.5
done
[ "$up" = 1 ] || { cat "$TMP/server.log" >&2; fail "server did not become healthy"; }

code() { curl -s -o "$TMP/body.json" -w '%{http_code}' "$@"; }
JSON=(-H 'content-type: application/json')

echo "5.a: create, get, join, roll, repeat join, path"
[ "$(code -X POST "${JSON[@]}" --data-binary @"$TMP/create.json" "$B/api/polls")" = 201 ] || fail "create poll: $(cat "$TMP/body.json")"
[ "$(code "$B/api/polls/$ID")" = 200 ] || fail "get poll: $(cat "$TMP/body.json")"
grep -q admin_hash "$TMP/body.json" && fail "get poll leaks admin_hash"
[ "$(code -X POST "${JSON[@]}" --data-binary @"$TMP/join.json" "$B/api/polls/$ID/join")" = 201 ] || fail "join: $(cat "$TMP/body.json")"
[ "$(code "$B/api/polls/$ID/roll")" = 200 ] || fail "roll: $(cat "$TMP/body.json")"
node -e "const r=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));if(r.commitments.length!==1||!r.root)process.exit(1)" "$TMP/body.json" || fail "roll does not list one commitment: $(cat "$TMP/body.json")"
[ "$(code -X POST "${JSON[@]}" --data-binary @"$TMP/join.json" "$B/api/polls/$ID/join")" = 409 ] || fail "second identical join is not 409"
[ "$(code "$B/api/polls/$ID/path/0")" = 404 ] || fail "/path/0 is not 404"

echo "5.a gate ok"
