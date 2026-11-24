#!/usr/bin/env bash
# Gate for task 1.a: workspace foundation. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "1.a gate FAILED: $*" >&2; exit 1; }

echo "1.a: dependency versions are exact and pinned"
node -e '
const fs = require("fs");
const files = ["package.json", ...fs.readdirSync("packages").map((d) => `packages/${d}/package.json`), ...fs.readdirSync("apps").map((d) => `apps/${d}/package.json`)];
const all = {};
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, ver] of Object.entries(j[key] || {})) {
      if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(ver)) { console.error(`${f}: ${name}@${ver} is not an exact version`); process.exit(1); }
      all[name] = ver;
    }
  }
}
const want = { "@playwright/test": "1.64.1", "@aztec/bb.js": "5.3.0", "@noir-lang/noir_wasm": "1.0.0", "@noir-lang/noir_js": "1.0.0" };
for (const [n, v] of Object.entries(want)) if (all[n] !== v) { console.error(`${n} must be ${v}, found ${all[n]}`); process.exit(1); }
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
for (const bad of ["better-sqlite3", "react", "tailwindcss"]) {
  for (const key of Object.keys(lock.packages)) {
    if (key === `node_modules/${bad}` || key.endsWith(`/node_modules/${bad}`)) { console.error(`${bad} is in package-lock.json`); process.exit(1); }
  }
}
' || fail "dependency pins"

echo "1.a: node:sqlite and bb.js resolve"
node -e "require('node:sqlite')" 2>/dev/null || fail "node:sqlite"
node -e "import('@aztec/bb.js').then(() => process.exit(0), (e) => { console.error(e); process.exit(1); })" || fail "@aztec/bb.js import"

echo "1.a: route stubs and server route modules exist"
for r in home create vote results manage verify how honest log styleguide prover-dev not-found; do
  test -f "apps/web/src/routes/$r/index.tsx" || fail "missing apps/web/src/routes/$r/index.tsx"
done
for r in health wellknown polls roll ballots lifecycle results events entries log og; do
  test -f "packages/server/src/routes/$r.ts" || fail "missing packages/server/src/routes/$r.ts"
done
for f in packages/server/src/{main,config,context,compose,logger,app,static}.ts packages/server/src/middleware/index.ts \
  apps/web/src/{app,main}.tsx apps/web/src/ui/shell.tsx apps/web/src/styles/global.css e2e/fixtures.ts playwright.config.ts \
  scripts/{build,check-budgets,lint-copy,check-no-skips}.mjs scripts/budgets.json; do
  test -f "$f" || fail "missing $f"
done

echo "1.a: spec titles are present"
for t in \
  "1.a every route renders its stub inside the shell" \
  "1.a unknown path renders the not-found route" \
  "1.a api health answers and unknown api path is a json 404" \
  "1.a responses carry COOP and COEP and crossOriginIsolated is true in the page" \
  "1.a a request to a third-party origin fails the test"; do
  grep -qF "$t" e2e/1.a-skeleton.spec.ts || fail "title not found: $t"
done

echo "1.a: copy lint and skip lint"
node scripts/lint-copy.mjs >/dev/null || fail "lint-copy fails on the tree"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"; if [ -n "${server_pid:-}" ]; then kill "$server_pid" 2>/dev/null || true; fi' EXIT
printf 'export const X = () => <p>Fast | simple</p>;\n' > "$tmp/bad.tsx"
if node scripts/lint-copy.mjs "$tmp/bad.tsx" >/dev/null 2>&1; then fail "lint-copy accepted 'Fast | simple'"; fi
printf 'Fast | simple\n' > "$tmp/bad.txt"
if node scripts/lint-copy.mjs "$tmp/bad.txt" >/dev/null 2>&1; then fail "lint-copy accepted 'Fast | simple' in a text file"; fi
node scripts/check-no-skips.mjs >/dev/null || fail "check-no-skips fails on the tree"

echo "1.a: build output"
if [ ! -f packages/server/dist/main.js ] || [ ! -f apps/web/dist/index.html ]; then
  npm run build >/dev/null || fail "npm run build"
fi
test -f packages/server/dist/main.js || fail "packages/server/dist/main.js missing"
test -f apps/web/dist/index.html || fail "apps/web/dist/index.html missing"
if grep -rE "https?://(fonts\.|cdn\.|unpkg|jsdelivr|googleapis)" apps/web/dist >/dev/null; then fail "external URL in apps/web/dist"; fi

echo "1.a: built server serves health and the SPA"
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
[ -n "$port" ] || fail "no listening line: $(cat "$log")"
[ "$port" != "0" ] || fail "listening line printed port 0"
code="$(curl -s -o "$tmp/health.json" -w '%{http_code}' "http://127.0.0.1:$port/api/health")"
[ "$code" = 200 ] || fail "/api/health answered $code"
grep -q '"ok":true' "$tmp/health.json" || fail "/api/health body: $(cat "$tmp/health.json")"
code="$(curl -s -o "$tmp/p.html" -w '%{http_code} %{content_type}' "http://127.0.0.1:$port/p/abc")"
case "$code" in "200 text/html"*) ;; *) fail "/p/abc answered $code" ;; esac
grep -q 'id="app"' "$tmp/p.html" || fail "/p/abc is not the app shell"
code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/nope")"
[ "$code" = 404 ] || fail "unknown api path answered $code"
kill "$server_pid"
wait "$server_pid" 2>/dev/null || true
server_pid=""

echo "1.a gate passed"
