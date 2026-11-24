#!/usr/bin/env bash
# Gate for task 2.b: reproducible circuit artifact and the fail-closed ZK package.
# Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "2.b gate FAILED: $*" >&2; exit 1; }

echo "2.b: committed artifact matches a fresh compile"
node scripts/compile-circuit.mjs --check >/dev/null 2>&1 || fail "compile-circuit --check on the real circuit"

echo "2.b: an edited circuit makes --check fail"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp -r circuits/sealed_ballot "$tmp/sealed_ballot"
echo "// gate edit" >> "$tmp/sealed_ballot/src/main.nr"
if node scripts/compile-circuit.mjs --check --circuit "$tmp/sealed_ballot" >/dev/null 2>&1; then
  fail "--check passed for a modified circuit"
fi

echo "2.b: manifest hashes equal the committed files"
node -e '
const fs = require("fs"), c = require("crypto");
const d = "packages/zk/artifacts/";
const m = JSON.parse(fs.readFileSync(d + "manifest.json", "utf8"));
const sha = (f) => c.createHash("sha256").update(fs.readFileSync(d + f)).digest("hex");
for (const [k, f] of [["bytecode_sha256", "sealed_ballot.json"], ["vk_sha256", "sealed_ballot.vk"]]) {
  if (!m[k] || m[k] !== sha(f)) { console.error(k + " does not match " + f); process.exit(1); }
}
const t = JSON.parse(fs.readFileSync(d + "selftest.json", "utf8"));
const v = fs.readFileSync("packages/zk/src/common/selftest-vector.ts", "utf8");
if (!v.includes(t.proof_b64u)) { console.error("selftest.json and selftest-vector.ts disagree"); process.exit(1); }
' || fail "manifest hashes"

echo "2.b: no bypass switch in the source"
if grep -rnE "process\.env|NODE_ENV|SKIP|MOCK|INSECURE" packages/zk/src --include=*.ts --exclude=*.test.ts; then
  fail "bypass strings found"
fi
if grep -rn "from 'node:\|from \"node:" packages/zk/src/browser.ts packages/zk/src/common; then
  fail "node: import in browser or common code"
fi

echo "2.b: unit tests"
out="$(npx vitest run packages/zk 2>&1)" || { echo "$out" >&2; fail "vitest packages/zk"; }
titles=(
  "compiled artifact matches the committed artifact byte for byte"
  "pedersen from bb.js satisfies the circuit, so it equals noir pedersen_hash"
  "merkle tree: incremental insert equals rebuild from leaves for 1, 2, 3, 17 leaves"
  "merkle path for every leaf of a 9 leaf tree proves against the root"
  "a valid proof verifies"
  "the same proof with a different signal is rejected"
  "the same proof with a different root, scope or nullifier is rejected"
  "a proof for a secret that is not on the roll cannot be generated"
  "garbage bytes and an empty proof are rejected without throwing"
  "a public input at or above the field modulus is rejected without throwing"
  "selfTest passes on the real backend and throws when the committed vector is tampered with"
  "createZk throws ZkInitError when the artifact does not match the manifest"
  "the verifier source has no bypass switch"
)
for t in "${titles[@]}"; do
  grep -rqF -- "$t" packages/zk/src || fail "missing test title: $t"
done
echo "2.b gate passed"
