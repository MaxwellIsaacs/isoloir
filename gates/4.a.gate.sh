#!/usr/bin/env bash
# Gate for task 4.a: server composition root. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
S=packages/server/src

fail() { echo "4.a gate FAILED: $*" >&2; exit 1; }

TMP="$(mktemp -d)"
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done
  rm -rf "$TMP"
}
trap cleanup EXIT
ART_SUM="$(sha256sum packages/zk/artifacts/* | sha256sum)"

echo "4.a: required test titles are present"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S" --include='*.test.ts' || fail "missing test title: $t"
done <<'TITLES'
compose runs the verifier self test before returning
the server exits non zero and never listens when the circuit artifact is corrupt
the server exits non zero when the self test vector is tampered with
health reports ready only from a composed context
verifyCredential returns false for garbage and true for a real credential
the verify queue runs at most verifyConcurrency at once and refuses beyond the limit
the server key is created once with mode 0600 and reused on restart
a malformed key file stops startup instead of creating a new key
append assigns consecutive seqs under 50 concurrent appends to one poll
appends to two polls do not block each other
memory state changes only after the database write succeeds
root history accepts the root after every join and rejects an unknown root
the server log gets a head entry for poll, close and tally and never contains a poll id
isAdmin accepts the right token and rejects others
ledger state is rebuilt identically after restart
no stub verifier exists in server source
TITLES

echo "4.a: no stub, always-true or skip switch in the verifier, compose or ledger"
if grep -rnEi "stub|always.?true|skip.?verif|insecure|NODE_ENV" "$S/verifier" "$S/compose.ts" "$S/ledger" --include=*.ts --exclude='*.test.ts'; then
  fail "forbidden word in verifier, compose or ledger source"
fi

echo "4.a: a build exists"
if [ ! -f packages/server/dist/main.js ] || [ ! -f packages/server/dist/testing/launch.js ] || [ ! -f apps/web/dist/index.html ]; then
  npm run build >"$TMP/build.log" 2>&1 || { tail -30 "$TMP/build.log" >&2; fail "npm run build"; }
fi

echo "4.a: unit tests pass"
if ! npx vitest run "$S/compose.test.ts" "$S/ledger" "$S/signer" "$S/verifier" "$S/routes/health.test.ts" "$S/routes/wellknown.test.ts" >"$TMP/vitest.log" 2>&1; then
  tail -40 "$TMP/vitest.log" >&2
  fail "vitest"
fi

free_port() { node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"; }

start_server() { # port datadir log
  SEALED_PORT="$1" SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$2" node packages/server/dist/main.js >/dev/null 2>"$3" &
  PIDS+=("$!")
  SERVER_PID=$!
}

wait_health() { # port
  local i
  for i in $(seq 1 120); do
    if curl -fsS "http://127.0.0.1:$1/api/health" 2>/dev/null; then return 0; fi
    kill -0 "$SERVER_PID" 2>/dev/null || return 1
    sleep 0.5
  done
  return 1
}

echo "4.a: server starts, answers ready, writes its key with mode 600"
PORT="$(free_port)"
DATA="$TMP/data"
start_server "$PORT" "$DATA" "$TMP/s1.log"
HEALTH="$(wait_health "$PORT")" || { cat "$TMP/s1.log" >&2; fail "server did not become healthy"; }
echo "$HEALTH" | grep -q '"verifier":"ready"' || fail "health does not report verifier ready: $HEALTH"
echo "$HEALTH" | grep -q '"circuit"' || fail "health has no circuit: $HEALTH"
KEY1="$(curl -fsS "http://127.0.0.1:$PORT/.well-known/sealed-key.json")"
ID1="$(echo "$KEY1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const k=JSON.parse(s);if(k.alg!=='ed25519'||!/^[0-9a-f]{16}\$/.test(k.key_id)||!k.pk)process.exit(1);console.log(k.key_id)})")" || fail "bad sealed-key.json: $KEY1"
MODE="$(stat -c %a "$DATA/server-key.json")"
[ "$MODE" = "600" ] || fail "server-key.json has mode $MODE, not 600"
kill "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null || true

echo "4.a: restart on the same data directory keeps the key id"
start_server "$PORT" "$DATA" "$TMP/s2.log"
wait_health "$PORT" >/dev/null || { cat "$TMP/s2.log" >&2; fail "server did not restart"; }
ID2="$(curl -fsS "http://127.0.0.1:$PORT/.well-known/sealed-key.json" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).key_id))")"
[ "$ID1" = "$ID2" ] || fail "key id changed on restart: $ID1 then $ID2"
[ "$(stat -c %a "$DATA/server-key.json")" = "600" ] || fail "key file mode changed on restart"
kill "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null || true

echo "4.a: a malformed key file stops the server"
echo 'garbage' >"$DATA/server-key.json"
PORT3="$(free_port)"
set +e
SEALED_PORT="$PORT3" SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$DATA" timeout 60 node packages/server/dist/main.js >/dev/null 2>"$TMP/s3.log"
CODE=$?
set -e
[ "$CODE" = 1 ] || fail "malformed key file: exit code $CODE, expected 1"
[ "$(cat "$DATA/server-key.json")" = "garbage" ] || fail "malformed key file was overwritten"

echo "4.a: a corrupted copy of the circuit artifact stops the server before it listens"
ART="$TMP/artifacts"
cp -r packages/zk/artifacts "$ART"
node -e "
const fs=require('fs');const f=process.argv[1];const b=fs.readFileSync(f);
b[Math.floor(b.length/2)]^=1;fs.writeFileSync(f,b);" "$ART/sealed_ballot.json"
cmp -s "$ART/sealed_ballot.json" packages/zk/artifacts/sealed_ballot.json && fail "the artifact copy was not changed"
PORT4="$(free_port)"
set +e
SEALED_PORT="$PORT4" SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$TMP/data4" timeout 60 node scripts/4.a-launch.mjs "$ART" >/dev/null 2>"$TMP/s4.log"
CODE=$?
set -e
[ "$CODE" = 1 ] || { cat "$TMP/s4.log" >&2; fail "corrupt artifact: exit code $CODE, expected 1 within 60 s"; }
grep -q "sealed listening" "$TMP/s4.log" && fail "the server announced it was listening"
if curl -s --max-time 2 "http://127.0.0.1:$PORT4/api/health" >/dev/null 2>&1; then fail "something listens on port $PORT4"; fi
grep -q '"event":"fatal"' "$TMP/s4.log" || fail "no fatal log line"
[ "$(sha256sum packages/zk/artifacts/* | sha256sum)" = "$ART_SUM" ] || fail "committed artifacts are modified"

echo "4.a gate ok"
