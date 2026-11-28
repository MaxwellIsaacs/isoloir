#!/usr/bin/env bash
# Gate for task 9.a: privacy and performance audit. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "9.a gate FAILED: $*" >&2; exit 1; }

echo "9.a: the fourteen privacy titles"
for t in \
  "9.a no request in a full session goes to any origin but the server" \
  "9.a no request url, header or body contains a voter secret, a ballot signing key or the admin secret" \
  "9.a the admin secret and invite tokens never appear in a url sent to the server or in a referrer" \
  "9.a the ballot request contains no plaintext choice and all ballots of a poll have the same size" \
  "9.a join and ballot requests carry no cookie, no etag echo and no client identifier that links them" \
  "9.a the roll is fetched whole: no request reveals a leaf index" \
  "9.a the server sets no cookies and the app uses no storage but its own vault keys" \
  "9.a the database and server log of the session contain no address, user agent or sub minute timestamp" \
  "9.a checkpoint times are rounded to the hour and entry times to the minute" \
  "9.a while sealed no response reveals anything about choices" \
  "9.a the content security policy blocks an injected inline script and an injected third party script" \
  "9.a vault contents are not readable from another origin's frame" \
  "9.a the poll id is not sent to any other poll's endpoints and the log page fingerprint lookup sends no id" \
  "9.a ballot arrival is not observable more finely than log order and one second coalescing"; do
  grep -rqF -- "$t" e2e/9.a-privacy.spec.ts || fail "privacy title not found: $t"
done

echo "9.a: the ten performance titles"
for t in \
  "9.a poll page: options are visible and tappable within 2.5 seconds on a throttled phone" \
  "9.a poll page: first load transfers under 150 KB before the prover is requested" \
  "9.a the prover, wasm and crs load only after first paint and never block input" \
  "9.a home page: create form is interactive within 2.5 seconds on a throttled phone" \
  "9.a results page: largest contentful paint under 2.5 seconds and layout shift under 0.05" \
  "9.a how and honest pages load no wasm and stay under 120 KB" \
  "9.a a second visit to a poll uses the stored credential and sends no join and proves nothing" \
  "9.a tap to cast takes under 300 ms once the credential is ready, unthrottled" \
  "9.a credential preparation finishes within 45 seconds on the throttled phone project" \
  "9.a static assets are compressed and hashed assets are cached immutably"; do
  grep -rqF -- "$t" e2e/9.a-perf.phone.spec.ts || fail "performance title not found: $t"
done
if grep -nE "\.(skip|fixme|only)\b|manual check" e2e/9.a-*.spec.ts e2e/9.a-helpers.ts; then fail "skip, fixme, only or manual check in the 9.a specs"; fi

echo "9.a: the server privacy tests"
npx vitest run packages/server/src/privacy >/dev/null 2>&1 || fail "npx vitest run packages/server/src/privacy"

echo "9.a: build output"
if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ] || [ ! -f apps/web/dist/.vite/manifest.json ]; then
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi

echo "9.a: bundle budgets"
node scripts/check-budgets.mjs >/dev/null || fail "node scripts/check-budgets.mjs"
node -e '
const b = JSON.parse(require("fs").readFileSync("scripts/budgets.json", "utf8"));
const v = b.routes && b.routes.vote;
if (!v || !(v.maxCompressedBytes <= 153600)) { console.error("budgets.json has no vote route budget of at most 153600 bytes"); process.exit(1); }
' || fail "scripts/budgets.json vote route budget"

echo "9.a: no tracker host in the built app outside the vendor chunks"
matches="$(grep -rnoE ".{0,40}(google-analytics|googletagmanager|googleapis|gstatic|posthog|sentry\.io|segment\.(com|io)|plausible\.io).{0,40}" apps/web/dist --include=*.js --include=*.html --include=*.css || true)"
if [ -n "$matches" ]; then
  echo "$matches"
  bad="$(echo "$matches" | grep -vE "^apps/web/dist/assets/(barretenberg|noirc_abi|acvm|prover\.worker|recount\.worker|thread\.worker)[^:]*:" || true)"
  [ -z "$bad" ] || fail "a tracker host is named in a non-vendor chunk"
fi

echo "9.a: the built server compresses, caches immutably and sets no cookie"
tmp="$(mktemp -d)"
server_pid=""
cleanup() {
  if [ -n "$server_pid" ] && kill -0 "$server_pid" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
    for _ in $(seq 50); do kill -0 "$server_pid" 2>/dev/null || break; sleep 0.1; done
    kill -9 "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
mkdir -p "$tmp/data"
SEALED_PORT=0 SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$tmp/data" node packages/server/dist/main.js >"$tmp/out" 2>"$tmp/err" &
server_pid=$!
origin=""
for _ in $(seq 1800); do
  origin="$(sed -n -E 's/.*sealed listening on (http:\/\/[0-9.]+:[0-9]+).*/\1/p' "$tmp/err" | head -1)"
  [ -n "$origin" ] && break
  kill -0 "$server_pid" 2>/dev/null || { cat "$tmp/err" >&2; fail "the server exited at start"; }
  sleep 0.1
done
[ -n "$origin" ] || { cat "$tmp/err" >&2; fail "the server did not start in 180 seconds"; }
for _ in $(seq 300); do
  if node -e "fetch(process.argv[1]).then(r=>r.json()).then(j=>process.exit(j.verifier==='ready'?0:1),()=>process.exit(1))" "$origin/api/health"; then break; fi
  sleep 1
done
js="$(curl -s "$origin/" | grep -oE 'src="/assets/[^"]+\.js"' | head -1 | sed -E 's/src="([^"]+)"/\1/')"
[ -n "$js" ] || fail "index.html names no main script"
head="$(curl -sD- -o /dev/null -H "Accept-Encoding: br, gzip" "$origin$js")"
echo "$head" | grep -qiE "^content-encoding: (br|gzip)" || { echo "$head"; fail "$js has no content-encoding"; }
echo "$head" | grep -qiE "^cache-control: .*immutable" || { echo "$head"; fail "$js is not cached immutably"; }
echo "$head" | grep -qiE "^vary: .*accept-encoding" || { echo "$head"; fail "$js has no Vary: Accept-Encoding"; }
if echo "$head" | grep -qiE "^date:"; then fail "$js carries a Date header"; fi
dat="$(curl -sD- -o /dev/null -H "Accept-Encoding: br, gzip" "$origin/crs/g2.dat")"
if echo "$dat" | grep -qiE "^content-encoding:"; then fail "the reference string is compressed"; fi
# A short scripted session: create, read, join, roll, results, entries, log, the pages.
session="$tmp/session.txt"
: >"$session"
id="$(node -e 'const a="0123456789abcdefghijklmnopqrstuvwxyz";let s="";for(let i=0;i<16;i++)s+=a[Math.floor(Math.random()*36)];process.stdout.write(s)')"
body='{"poll_id":"'"$id"'","def":{"questions":[{"kind":"single","prompt":"Gate?","options":["A","B"]}],"eligibility":"link","max_voters":50,"results":"sealed","unseal":"organiser","revote":false},"seal_pk":"'"$(node -e 'process.stdout.write(Buffer.from(require("crypto").randomBytes(32)).toString("base64url"))')"'","admin_hash":"'"$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"'"}'
curl -sD- -o /dev/null -H "Content-Type: application/json" -d "$body" "$origin/api/polls" >>"$session"
for p in "/" "/p/$id" "/p/$id/results" "/how" "/honest" "/log" "/api/polls/$id" "/api/polls/$id/roll" "/api/polls/$id/results" "/api/polls/$id/entries?from=0&limit=50" "/api/log?from=0&limit=20" "/.well-known/sealed-key.json" "/api/health"; do
  curl -sD- -o /dev/null -H "Accept-Encoding: br, gzip" "$origin$p" >>"$session"
done
curl -sD- -o /dev/null -H "Content-Type: application/json" -d '{"commitment":"0x01"}' "$origin/api/polls/$id/join" >>"$session"
grep -c "^HTTP/" "$session" | grep -qE "^1[5-9]$|^[2-9][0-9]$" || fail "the scripted session made too few requests"
if grep -qi "^set-cookie:" "$session"; then grep -i "^set-cookie:" "$session"; fail "a response set a cookie"; fi
if grep -qi "^date:" "$session"; then fail "a response carried a Date header"; fi
# ETags exist only on the public log pages (/api/log, /entries), where they are the log head; the voter path has none.
voter="$tmp/voter.txt"
: >"$voter"
for p in "/api/polls/$id" "/api/polls/$id/roll" "/api/polls/$id/results" "/p/$id"; do curl -sD- -o /dev/null -H "Accept-Encoding: br, gzip" "$origin$p" >>"$voter"; done
if grep -qi "^etag:" "$voter"; then fail "a voter path response carried an ETag"; fi
if grep -E "^\{" "$tmp/err" | grep -qE "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"; then fail "a log line carries a second-precision time"; fi

echo "9.a gate ok"
