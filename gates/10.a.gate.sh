#!/usr/bin/env bash
# Gate for task 10.a: release gate. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "10.a gate FAILED: $*" >&2; exit 1; }

echo "10.a: reproducibility (scripts/10.a-repro.sh, two builds from clean)"
timeout 720 bash scripts/10.a-repro.sh >/tmp/sealed-10a-repro.log 2>&1 || { tail -30 /tmp/sealed-10a-repro.log >&2; fail "scripts/10.a-repro.sh exited non-zero"; }
tail -1 /tmp/sealed-10a-repro.log

echo "10.a: the five release titles"
SPEC=e2e/10.a-release.spec.ts
[ -f "$SPEC" ] || fail "$SPEC is missing"
for t in \
  "10.a release: a first time user creates a poll and five people vote on phones and the result is recounted by the cli" \
  "10.a release: an invite poll with a deadline and automatic opening completes unattended" \
  "10.a release: every route renders with no console error and no failed request in both projects" \
  "10.a release: every route passes axe in both colour schemes" \
  "10.a release: no third party request across the whole suite"; do
  grep -qF -- "$t" "$SPEC" || fail "title not found: $t"
done
if grep -nE "\.(skip|fixme|only)\b|manual check|toHaveScreenshot|toMatchSnapshot" e2e/10.a-*.ts; then fail "skip, fixme, only, a snapshot or a manual check in the 10.a spec"; fi

echo "10.a: screenshots"
shopt -s nullglob
shots=(docs/shots/*.png)
[ "${#shots[@]}" -ge 28 ] || fail "only ${#shots[@]} PNGs in docs/shots, need at least 28"
for f in "${shots[@]}"; do
  size="$(stat -c %s "$f")"
  [ "$size" -le 409600 ] || fail "$f is $size bytes, over 409600"
  [ "$size" -ge 5000 ] || fail "$f is $size bytes, under 5000 (a blank shot)"
done
for name in home create-more-options manage vote-ready vote-sealing vote-cast results-sealed results-open results-ranked verify-passed how honest log; do
  for dev in phone desktop; do
    [ -f "docs/shots/$name.$dev.png" ] || fail "docs/shots/$name.$dev.png is missing"
  done
done
[ -f docs/shots/vote-ready.phone.dark.png ] || fail "docs/shots/vote-ready.phone.dark.png is missing"
[ -f docs/shots/results-open.desktop.dark.png ] || fail "docs/shots/results-open.desktop.dark.png is missing"

echo "10.a: docs/RELEASE.md"
REL=docs/RELEASE.md
[ -f "$REL" ] || fail "$REL is missing"
[ "$(grep -c "" "$REL")" -ge 40 ] || fail "$REL has fewer than 40 lines"
MANIFEST=packages/zk/artifacts/manifest.json
bc="$(node -p "require('./$MANIFEST').bytecode_sha256")"
vk="$(node -p "require('./$MANIFEST').vk_sha256")"
grep -qF "$bc" "$REL" || fail "$REL does not contain bytecode_sha256 $bc"
grep -qF "$vk" "$REL" || fail "$REL does not contain vk_sha256 $vk"
if grep -nE "—|–" "$REL"; then fail "an em or en dash is in $REL"; fi
if grep -in "blockchain" "$REL" | grep -iv "not a blockchain" | grep -q .; then fail "$REL uses 'blockchain' outside saying Sealed is not one"; fi
grep -qF "deploy/README.md" "$REL" || fail "$REL does not point at deploy/README.md"
grep -qF "THREAT_MODEL.md" "$REL" || fail "$REL does not link the threat model"

echo "10.a: no report, database, key or node_modules file is tracked"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  bad="$(git ls-files | grep -E "(^|/)(DONE|TESTS|BLOCKED)\.md$|node_modules/|\.db$|server-key\.json$" || true)"
  [ -z "$bad" ] || { echo "$bad" >&2; fail "a forbidden file is tracked"; }
else
  echo "10.a: no git metadata, checking the tree instead"
  bad="$(find . -path ./node_modules -prune -o -path '*/node_modules' -prune -o -type f \( -name DONE.md -o -name TESTS.md -o -name BLOCKED.md \) -print)"
  [ -z "$bad" ] || { echo "$bad" >&2; fail "a DONE.md, TESTS.md or BLOCKED.md exists"; }
fi

echo "10.a: every task left its gate"
gates=(gates/*.gate.sh)
[ "${#gates[@]}" -eq 33 ] || fail "${#gates[@]} gates in gates/, expected 33"
for g in "${gates[@]}"; do bash -n "$g" || fail "$g does not parse"; done

echo "10.a gate ok"
