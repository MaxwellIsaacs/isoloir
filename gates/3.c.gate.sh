#!/usr/bin/env bash
# Gate for task 3.c: browser prover, self-hosted CRS. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.c gate FAILED: $*" >&2; exit 1; }

echo "3.c: committed CRS files match the manifest with the network unreachable"
HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 node scripts/fetch-crs.mjs --check >/dev/null || fail "fetch-crs --check"

echo "3.c: CRS size"
kb="$(du -sk apps/web/public/crs | cut -f1)"
[ "$kb" -le 12288 ] || fail "apps/web/public/crs is ${kb} KB, over 12288"

echo "3.c: test titles are present"
for t in \
  "3.c a credential is proved and verified in the browser with zero third party requests" \
  "3.c a tampered signal is rejected in the browser" \
  "3.c the page stays responsive while proving" \
  "3.c proving works without cross origin isolation using one thread" \
  "3.c prove time is reported and under 60 seconds on the phone project"; do
  grep -qF "$t" e2e/3.c-prover.spec.ts || fail "e2e title not found: $t"
done
for t in \
  "crs fetch wrapper maps both CDN hosts to /crs and honours Range" \
  "crs fetch wrapper refuses any other cross origin url" \
  "committed crs files match the manifest"; do
  grep -rqF "$t" apps/web/src/prover --include='*.test.ts' || fail "unit title not found: $t"
done

echo "3.c: the main thread file starts a worker and never loads the prover itself"
grep -rn "new Worker" apps/web/src/prover >/dev/null || fail "no 'new Worker' under apps/web/src/prover"
if grep -nE "createZk|UltraHonkBackend" apps/web/src/prover/index.ts; then fail "prover/index.ts loads the prover on the main thread"; fi

echo "3.c: build output carries every CRS file"
if [ ! -f apps/web/dist/index.html ] || [ ! -d apps/web/dist/crs ]; then
  npm run build >/dev/null || fail "npm run build"
fi
node -e '
const fs = require("fs");
const m = JSON.parse(fs.readFileSync("scripts/crs.manifest.json", "utf8"));
for (const f of m.files) {
  const p = `apps/web/dist/crs/${f.name}`;
  if (!fs.existsSync(p) || fs.statSync(p).size !== f.length) { console.error(`missing or wrong size: ${p}`); process.exit(1); }
}
' || fail "apps/web/dist/crs does not hold the manifest files"
ls apps/web/dist/assets | grep -q '^prover.worker-' || fail "no prover worker chunk in the build"

echo "3.c gate ok"
