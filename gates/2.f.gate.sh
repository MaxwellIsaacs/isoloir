#!/usr/bin/env bash
# Gate for task 2.f: server middleware. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "2.f gate FAILED: $*" >&2; exit 1; }

echo "2.f: unit tests"
npx vitest run packages/server/src/middleware >/dev/null 2>&1 || fail "vitest packages/server/src/middleware"

echo "2.f: test titles"
for t in \
  "eleventh create in an hour is refused with 429 and Retry-After" \
  "limits are per client key and per bucket" \
  "per poll join limit applies on top of the global join limit" \
  "the window slides: requests are allowed again after it passes" \
  "X-Forwarded-For is ignored unless SEALED_TRUST_PROXY is 1" \
  "the client key is an hmac and the raw address appears nowhere in limiter state" \
  "limiter memory is bounded at 50000 keys" \
  "a 65 KB body is refused with 413 before parsing" \
  "readJson reports the failing path and never echoes the value" \
  "every response carries the full security header set" \
  "the content security policy allows no third party origin and no inline script" \
  "unknown errors become a 500 without a stack trace" \
  "nothing in middleware logs an address or a user agent"; do
  grep -rqF "$t" packages/server/src/middleware || fail "title not found: $t"
done

echo "2.f: no console, x-real-ip or user-agent in middleware sources"
hits="$(grep -rnEi "console\.|x-real-ip|user-agent" packages/server/src/middleware --include=*.ts | grep -v '\.test\.ts:' || true)"
[ -z "$hits" ] || fail "forbidden strings: $hits"

echo "2.f: build output"
if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ] || [ ! -f packages/server/dist/middleware/limit.js ]; then
  npm run build >/dev/null || fail "npm run build"
fi
test -f packages/server/dist/middleware/limit.js || fail "dist lacks middleware/limit.js"

echo "2.f: built server sends security headers and rate limits"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"; if [ -n "${server_pid:-}" ]; then kill "$server_pid" 2>/dev/null || true; fi' EXIT
mkdir -p "$tmp/data"
log="$tmp/server.log"
SEALED_PORT=0 SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$tmp/data" node packages/server/dist/main.js 2>"$log" &
server_pid=$!
port=""
for _ in $(seq 1 100); do
  port="$(grep -oE 'sealed listening on http://127\.0\.0\.1:[0-9]+' "$log" | grep -oE '[0-9]+$' | head -n1 || true)"
  [ -n "$port" ] && break
  kill -0 "$server_pid" 2>/dev/null || fail "server exited: $(cat "$log")"
  sleep 0.2
done
[ -n "$port" ] && [ "$port" != "0" ] || fail "no listening port: $(cat "$log")"

for path in / /api/health; do
  headers="$(curl -sD- -o /dev/null "http://127.0.0.1:$port$path" | tr -d '\r' | tr 'A-Z' 'a-z')"
  for want in "content-security-policy:" "cross-origin-opener-policy: same-origin" "cross-origin-embedder-policy: require-corp" "referrer-policy: no-referrer"; do
    printf '%s\n' "$headers" | grep -qF "$want" || fail "$path lacks $want"
  done
done

got429=0
retry=""
for _ in $(seq 1 700); do
  out="$(curl -sD- -o /dev/null "http://127.0.0.1:$port/api/health" | tr -d '\r' | tr 'A-Z' 'a-z')"
  if printf '%s\n' "$out" | head -n1 | grep -q ' 429'; then
    got429=1
    retry="$(printf '%s\n' "$out" | grep -E '^retry-after:' || true)"
    break
  fi
done
[ "$got429" = 1 ] || fail "700 GET /api/health requests never got a 429"
[ -n "$retry" ] || fail "429 carried no retry-after header"
if grep -qE 'curl/|"ip"' "$log"; then fail "server log mentions a client: $(cat "$log")"; fi

kill "$server_pid"
wait "$server_pid" 2>/dev/null || true
server_pid=""
echo "2.f gate passed"
