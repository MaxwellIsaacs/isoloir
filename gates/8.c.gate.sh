#!/usr/bin/env bash
# Gate for task 8.c: deploy artefacts and smoke test. Nothing is deployed: the server runs as a
# child process of this gate on a free port with a temp data dir. Never calls gates/run.sh,
# npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "8.c gate FAILED: $*" >&2; exit 1; }

echo "8.c: the six files exist"
for f in deploy/sealed.service deploy/Caddyfile deploy/build.sh deploy/smoke.sh deploy/backup.sh deploy/README.md; do
  [ -s "$f" ] || fail "$f is missing or empty"
done

echo "8.c: shell scripts parse and start with set -euo pipefail"
for f in deploy/*.sh; do
  bash -n "$f" || fail "$f does not parse"
  first="$(grep -vE '^(#|\s*$)' "$f" | head -1)"
  [ "$first" = "set -euo pipefail" ] || fail "$f does not start with set -euo pipefail"
done

echo "8.c: no sudo, no old ports, no stripped COOP/COEP"
if grep -n "sudo" deploy/*.sh deploy/sealed.service; then fail "sudo in a deploy script or the unit"; fi
if grep -nE "header_down -Cross-Origin|3010|:8080|8871" deploy/Caddyfile deploy/sealed.service; then
  fail "the Caddyfile or the unit strips a cross-origin header or names an old voterchain port"
fi

echo "8.c: the unit"
U=deploy/sealed.service
grep -q "^Environment=SEALED_PORT=8830$" "$U" || fail "$U has no SEALED_PORT=8830"
grep -q "^Restart=on-failure$" "$U" || fail "$U has no Restart=on-failure"
grep -qE "^Environment=\"?PATH=" "$U" || fail "$U has no PATH= line"
grep -q "^NoNewPrivileges=yes$" "$U" || fail "$U has no NoNewPrivileges=yes"

echo "8.c: no script runs the service manager"
if grep -n "systemctl" deploy/*.sh scripts/8.c-*; then fail "a deploy script names the service manager"; fi
if grep -nE "^[^#]*systemctl" "$U"; then fail "$U names the service manager outside a comment"; fi

echo "8.c: build output"
if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ] || [ ! -f packages/recount/dist/cli.js ]; then
  npm run build >/dev/null 2>&1 || fail "npm run build"
fi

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

echo "8.c: start the built server on a free port"
mkdir -p "$tmp/data"
SEALED_PORT=0 SEALED_HOST=127.0.0.1 SEALED_DATA_DIR="$tmp/data" SEALED_TRUST_PROXY=1 \
  node packages/server/dist/main.js >"$tmp/server.out" 2>"$tmp/server.err" &
server_pid=$!
origin=""
for _ in $(seq 1800); do
  origin="$(sed -n -E 's/.*sealed listening on (http:\/\/[0-9.]+:[0-9]+).*/\1/p' "$tmp/server.err" "$tmp/server.out" | head -1)"
  [ -n "$origin" ] && break
  kill -0 "$server_pid" 2>/dev/null || { cat "$tmp/server.err" >&2; fail "the server exited at start"; }
  sleep 0.1
done
[ -n "$origin" ] || { cat "$tmp/server.err" >&2; fail "the server did not start in 180 seconds"; }
echo "8.c: server at $origin"
# The verifier warms up after listening; wait until health says ready.
for _ in $(seq 300); do
  if node -e "fetch(process.argv[1]).then(r=>r.json()).then(j=>process.exit(j.verifier==='ready'?0:1),()=>process.exit(1))" "$origin/api/health"; then break; fi
  sleep 1
done

echo "8.c: deploy/smoke.sh $origin"
bash deploy/smoke.sh "$origin" || { tail -20 "$tmp/server.err" >&2; fail "deploy/smoke.sh exited non-zero"; }

echo "8.c: deploy/backup.sh"
bash deploy/backup.sh "$tmp/data" "$tmp/backup" || fail "deploy/backup.sh exited non-zero"
dest="$(find "$tmp/backup" -mindepth 1 -maxdepth 1 -type d | head -1)"
[ -n "$dest" ] || fail "no dated backup directory"
[ "$(stat -c %a "$dest")" = 700 ] || fail "the backup directory is not mode 0700"
for f in sealed.db server-key.json; do
  [ -f "$dest/$f" ] || fail "$f is not in the backup"
  mode="$(stat -c %a "$dest/$f")"
  [ $((8#$mode & 8#177)) -eq 0 ] || fail "$f in the backup has mode $mode, wider than 600"
done
cmp -s "$tmp/data/server-key.json" "$dest/server-key.json" || fail "the backed up server key differs"
node --no-warnings -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1], { readOnly: true });
const n = db.prepare(\"SELECT count(*) AS n FROM sqlite_master WHERE type='table'\").get().n;
if (!(n > 0)) process.exit(1);
" "$dest/sealed.db" || fail "the backed up database has no tables"

echo "8.c gate ok"
