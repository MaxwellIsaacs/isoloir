#!/usr/bin/env bash
# Gate for task 9.b: documentation (PROTOCOL, THREAT_MODEL, OPERATIONS, README). A text checker.
# Never calls gates/run.sh, npm test or npm run e2e. Uses grep, a few tsx one-liners and sha256sum.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
export PATH="$PWD/node_modules/.bin:$PATH"

fail() { echo "9.b gate FAILED: $*" >&2; exit 1; }

README=README.md
PROTOCOL=docs/PROTOCOL.md
THREAT=docs/THREAT_MODEL.md
OPS=docs/OPERATIONS.md
FILES=("$README" "$PROTOCOL" "$THREAT" "$OPS")

echo "9.b: the four files exist with the required length"
for f in "${FILES[@]}"; do
  [ -s "$f" ] || fail "$f is missing or empty"
done
lines() { grep -c "" "$1"; }
[ "$(lines "$PROTOCOL")" -ge 250 ] || fail "$PROTOCOL has fewer than 250 lines"
[ "$(lines "$THREAT")" -ge 150 ] || fail "$THREAT has fewer than 150 lines"
[ "$(lines "$OPS")" -ge 80 ] || fail "$OPS has fewer than 80 lines"

echo "9.b: the not-a-blockchain rule"
for f in "$README" "$THREAT"; do
  [ "$(grep -c "not a blockchain" "$f")" -ge 1 ] || fail "$f never says 'not a blockchain'"
done
for f in "${FILES[@]}"; do
  if grep -in "blockchain" "$f" | grep -iv "not a blockchain" | grep -q .; then
    grep -in "blockchain" "$f" | grep -iv "not a blockchain" >&2
    fail "$f uses 'blockchain' outside the sentence that says Sealed is not one"
  fi
done

echo "9.b: no em or en dashes"
if grep -nE "—|–" "${FILES[@]}"; then fail "an em or en dash is present in a documentation file"; fi

echo "9.b: every limit id of the honest page is in the threat model"
LIMITS_TS=apps/web/src/routes/honest/limits.ts
[ -f "$LIMITS_TS" ] || fail "$LIMITS_TS is missing"
ids="$(grep -oE "id: '[a-z_]+'" "$LIMITS_TS" | sed -E "s/id: '([a-z_]+)'/\1/")"
[ -n "$ids" ] || fail "no limit ids found in $LIMITS_TS"
for id in $ids; do
  grep -qE "(^#+ .*\b$id\b|\`$id\`)" "$THREAT" || fail "limit id '$id' is not a heading or a code span in $THREAT"
done
for id in coercion per_browser network_correlation split_view organiser_controls_roll server_held_key browser_storage public_order; do
  echo "$ids" | grep -qx "$id" || fail "expected limit id '$id' is no longer in $LIMITS_TS"
done

echo "9.b: every cited test title exists in the tree"
titles="$(grep -oP 'test: `\K[^`]+' "$THREAT" | sort -u)"
[ -n "$titles" ] || fail "$THREAT cites no test titles (test: \`...\`)"
count=0
while IFS= read -r title; do
  [ -n "$title" ] || continue
  count=$((count + 1))
  if ! grep -rqF --exclude-dir=node_modules --exclude-dir=docs --exclude-dir=.git --exclude-dir=dist -- "$title" .; then
    fail "cited test title does not exist in the tree: $title"
  fi
done <<<"$titles"
[ "$count" -ge 20 ] || fail "only $count distinct test titles are cited; the threat model must back its claims"

echo "9.b: every error code and every API path is in the protocol document"
codes="$(tsx --eval "import { ERROR_CODES } from './packages/protocol/src/core/errors.ts'; console.log(Object.keys(ERROR_CODES).join('\n'))")"
[ -n "$codes" ] || fail "could not read ERROR_CODES with tsx"
for code in $codes; do
  grep -qF "\`$code\`" "$PROTOCOL" || fail "error code '$code' is not in $PROTOCOL"
done
for path in \
  "POST /api/polls" \
  "GET /api/polls/:id" \
  "GET /api/polls/:id/roll" \
  "POST /api/polls/:id/join" \
  "POST /api/polls/:id/ballots" \
  "POST /api/polls/:id/revotes" \
  "POST /api/polls/:id/close" \
  "POST /api/polls/:id/unseal" \
  "GET /api/polls/:id/admin" \
  "GET /api/polls/:id/results" \
  "GET /api/polls/:id/entries" \
  "GET /api/polls/:id/bundle" \
  "GET /api/polls/:id/events" \
  "GET /api/log" \
  "GET /.well-known/sealed-key.json" \
  "GET /api/health"; do
  # The path ends the code span, or is followed by its query string.
  grep -qF "\`$path\`" "$PROTOCOL" || grep -qF "\`$path?" "$PROTOCOL" || fail "API path '$path' is not in $PROTOCOL"
done

echo "9.b: the worked example hashes match the fixture and are reproducible with sha256sum"
FIXTURE=fixtures/bundles/single-5.json
[ -f "$FIXTURE" ] || fail "$FIXTURE is missing"
expected="$(tsx --eval "
import { readFileSync } from 'node:fs';
import { entryHash } from './packages/protocol/src/log/index.ts';
import { canonical } from './packages/protocol/src/core/index.ts';
const b = JSON.parse(readFileSync('$FIXTURE', 'utf8'));
for (const i of [0, 1, 13]) {
  const e = b.entries[i];
  console.log(entryHash(e) + ' ' + canonical({ seq: e.seq, type: e.type, body: e.body, prev: e.prev }));
}
console.log(b.checkpoint.head + ' ' + b.checkpoint.size + ' ' + b.checkpoint.key_id);
")"
[ -n "$expected" ] || fail "could not recompute the entry hashes with tsx"
while IFS=' ' read -r hash canon; do
  [ -n "$hash" ] || continue
  case "$canon" in
    \{*)
      grep -qF "$hash" "$PROTOCOL" || fail "entry hash $hash is not in $PROTOCOL"
      # The canonical text printed in the document must be the exact preimage.
      grep -qxF "$canon" "$PROTOCOL" || fail "the canonical text for entry hash $hash is not printed verbatim in $PROTOCOL"
      got="$(printf '%s' "$canon" | sha256sum | cut -d' ' -f1)"
      [ "$got" = "$hash" ] || fail "sha256sum of the canonical text gives $got, the code gives $hash"
      ;;
    *)
      grep -qF "$hash" "$PROTOCOL" || fail "checkpoint head $hash is not in $PROTOCOL"
      ;;
  esac
done <<<"$expected"
entry0="$(printf '%s\n' "$expected" | head -1 | cut -d' ' -f1)"
[ "$entry0" = "22e3a022ac28a1629a94c3901da88d09bbb534f4b8598b761a66d318fa07afe2" ] || fail "entry 0 of $FIXTURE changed; the worked example needs an update"

echo "9.b: every relative link resolves"
for f in "${FILES[@]}"; do
  dir="$(dirname "$f")"
  links="$(grep -oE '\]\([^)]+\)' "$f" | sed -E 's/^\]\((.*)\)$/\1/' | grep -vE '^(https?:|mailto:|#)' || true)"
  while IFS= read -r link; do
    [ -n "$link" ] || continue
    target="${link%%#*}"
    [ -n "$target" ] || continue
    [ -e "$dir/$target" ] || fail "$f links to '$link' but $dir/$target does not exist"
  done <<<"$links"
done

echo "9.b: the documents name the real things"
grep -qF "Deviations from the spec" "$PROTOCOL" || fail "$PROTOCOL has no 'Deviations from the spec' section"
grep -qF "deploy/README.md" "$OPS" || fail "$OPS does not point at deploy/README.md"
grep -qF "server-key.json" "$OPS" || fail "$OPS does not name server-key.json"
grep -qF "SEALED_TRUST_PROXY" "$OPS" || fail "$OPS does not explain SEALED_TRUST_PROXY"
grep -qF "legacy/REVIEW.md" "$THREAT" || fail "$THREAT does not map legacy/REVIEW.md"
grep -qiF "manual check" "${FILES[@]}" && fail "a documentation file says 'manual check'"

echo "9.b gate passed"
