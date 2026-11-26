#!/usr/bin/env bash
# Gate for task 8.a: security regression suite. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "8.a gate FAILED: $*" >&2; exit 1; }
dir=packages/server/src/security

echo "8.a: the thirty titles"
n=0
while IFS= read -r t; do
  [ -n "$t" ] || continue
  grep -rqF -- "$t" "$dir" --include=*.test.ts || fail "title not found: $t"
  n=$((n + 1))
done <<'TITLES'
8.a a server whose circuit artifact is corrupt exits non zero and never accepts a connection
8.a a server whose self test vector is tampered exits non zero
8.a with PATH empty and HOME unset the server still starts with a ready verifier or refuses to start, and never starts unverified
8.a a garbage proof is refused over http and the log does not grow
8.a 200 random and mutated ballots never produce a 201
8.a there is no environment variable that turns verification off
8.a source audit: no stub verifier, no always true branch
8.a every accepted ballot is downloadable with its proof and re-verifies outside the server
8.a the roll is public and the bundle root history matches it
8.a a voter holds a signed receipt and a dropped ballot is detected by checkReceipt
8.a a rewritten entry is detected by verifyChain and by the recount
8.a the server never stores or sees a plaintext choice before unseal in organiser mode
8.a there is no per slot path endpoint
8.a no response and no log line of a full voting session contains the client address or user agent
8.a the database has no address, user agent or sub minute time column after a full session
8.a results expose no tally and no per option data while sealed
8.a ciphertext length is identical for every choice of a single question poll
8.a an invite token has 128 bits and 5000 wrong guesses do not join and trip the rate limit
8.a one client cannot fill a link poll: the per poll join limit stops it
8.a poll creation is rate limited per client
8.a verification of 20 concurrent ballots does not block reads on other polls
8.a a failed database write leaves memory and disk in agreement
8.a the tally equals a recount for 30 random small polls
8.a ballot count and results never disagree at any point of a session
8.a the server survives SIGKILL at a random moment during 30 appends and restarts consistent
8.a every poll scope is below the field modulus for 10000 random poll ids
8.a a proof for one signal does not verify for another
8.a proofs made by the browser build of bb.js verify in the node build
8.a headers: csp, coop, coep, no referrer on html and api responses
8.a oversized bodies, deep json and wrong content types are refused cheaply
TITLES
[ "$n" -eq 30 ] || fail "expected 30 titles, checked $n"

echo "8.a: no skipped, focused or manual tests"
if grep -rnE "\.(skip|fixme|only)\b|manual check" "$dir" --include=*.ts; then fail "skip, fixme, only or manual check in the 8.a suite"; fi

echo "8.a: README table rows"
readme="$dir/README.md"
[ -f "$readme" ] || fail "$readme is missing"
for phrase in "finding 1" "finding 2" "finding 3" "weak passphrase" "no rate limiting" "global lock" "memory before db" "tally lag" "thin tests" "election id vs modulus" "unconstrained choice" "proof format"; do
  grep -iE "^\|.*${phrase}" "$readme" >/dev/null || fail "README has no table row for: $phrase"
done

echo "8.a: the source audit runs"
if [ -d node_modules ]; then
  npx vitest run "$dir/fail-closed.test.ts" -t "source audit" >/tmp/sealed-8a-gate.log 2>&1 || { tail -30 /tmp/sealed-8a-gate.log >&2; fail "source audit test failed"; }
fi
echo "8.a gate passed"
