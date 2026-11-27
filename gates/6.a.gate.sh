#!/usr/bin/env bash
# Gate for task 6.a: HTML shell, share previews, Open Graph image. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
S=packages/server/src

fail() { echo "6.a gate FAILED: $*" >&2; exit 1; }

TMP="$(mktemp -d)"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "6.a: test titles"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S/static.test.ts" "$S/og" "$S/routes/og.test.ts" || fail "missing test title: $t"
done <<'TITLES'
a poll page carries the question in title and og:title, escaped
a question with html and quotes cannot break out of the meta tag
the manage and verify pages never contain the question
results meta reflects sealed and unsealed states
poll pages are noindex and site pages are indexable
an unknown poll page is the app shell with generic meta and noindex
og image is a 1200 by 630 png
og image for a 280 character question renders without overflow
og image contains no option text
og images are cached and carry an etag
path traversal is refused
wasm and dat files have the right content type
TITLES
for t in \
  "6.a the served poll page has og tags before any script runs" \
  "6.a the og image loads in the page context under the content security policy"; do
  grep -qF -- "$t" e2e/6.a-share.spec.ts || fail "missing e2e title: $t"
done

echo "6.a: unit tests"
if ! npx vitest run "$S/static.test.ts" "$S/og" "$S/routes/og.test.ts" >"$TMP/vitest.log" 2>&1; then
  tail -40 "$TMP/vitest.log" >&2
  fail "vitest"
fi

if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ] || [ ! -f packages/protocol/dist/core/index.js ]; then
  echo "6.a: build output missing, running npm run build"
  npm run build >"$TMP/build.log" 2>&1 || { tail -30 "$TMP/build.log" >&2; fail "npm run build"; }
fi

PORT="$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
SEALED_PUBLIC_ORIGIN=https://sealed.example SEALED_PORT="$PORT" SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$TMP/data" \
  node packages/server/dist/main.js >/dev/null 2>"$TMP/server.log" &
SERVER_PID=$!
B="http://127.0.0.1:$PORT"
up=0
for _ in $(seq 1 240); do
  if curl -fsS "$B/api/health" >/dev/null 2>&1; then up=1; break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 0.5
done
[ "$up" = 1 ] || { cat "$TMP/server.log" >&2; fail "server did not become healthy"; }

echo "6.a: create a poll with markup in the question"
ID="$(npx tsx scripts/6.a-create.ts "$B" 'Where should we eat <b>tonight</b>?')" || fail "scripts/6.a-create.ts"
[ -n "$ID" ] || fail "no poll id"

echo "6.a: poll page, manage page, share image"
curl -fsS "$B/p/$ID" >"$TMP/poll.html" || fail "GET /p/<id>"
grep -F 'og:title' "$TMP/poll.html" | grep -qF '&lt;b&gt;' || fail "og:title does not carry the escaped question"
grep -qF '<b>tonight' "$TMP/poll.html" && fail "raw <b>tonight in the poll page"
grep -qF "https://sealed.example/og/p/$ID.png" "$TMP/poll.html" || fail "og:image is not the absolute url"
curl -fsS "$B/p/$ID/manage" >"$TMP/manage.html" || fail "GET /p/<id>/manage"
grep -qF 'tonight' "$TMP/manage.html" && fail "the manage page contains the question"
curl -fsS -o "$TMP/x.png" "$B/og/p/$ID.png" || fail "GET /og/p/<id>.png"
node -e '
const b = require("fs").readFileSync(process.argv[1]);
const sig = [137, 80, 78, 71, 13, 10, 26, 10];
if (b.length < 33 || !sig.every((v, i) => b[i] === v)) { console.error("not a png"); process.exit(1); }
const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
if (w !== 1200 || h !== 630) { console.error(`png is ${w} by ${h}`); process.exit(1); }
' "$TMP/x.png" || fail "share image is not a 1200 by 630 png"

echo "6.a gate ok"
