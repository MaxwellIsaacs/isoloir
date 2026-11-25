#!/usr/bin/env bash
# Gate for task 3.b: server store on node:sqlite. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "3.b gate FAILED: $*" >&2; exit 1; }
S=packages/server/src/store

echo "3.b: store tests pass"
npx vitest run "$S" >/dev/null 2>&1 || { npx vitest run "$S" 2>&1 | tail -30 >&2; fail "vitest $S"; }

echo "3.b: every required test title is present"
while IFS= read -r t; do
  grep -rqF -- "$t" "$S" --include='*.test.ts' || fail "missing test title: $t"
done <<'TITLES'
migrations apply once and are idempotent on reopen
create poll then read it back
append rejects a wrong seq or a wrong prev and writes nothing
a duplicate nullifier is refused by the database and the log is unchanged
a duplicate commitment is refused by the database and the log is unchanged
an invite can be used once, an unknown invite is refused
the roll cannot exceed max_voters
append is atomic: a failure in the middle leaves no partial rows
data survives close and reopen byte for byte
a process killed mid write leaves a consistent database
no table has a column for an address, a user agent or a per entry timestamp
duePolls returns only open polls past their closing minute
TITLES

echo "3.b: node:sqlite only"
if grep -rn "better-sqlite3\|sqlite3'" "$S"; then fail "forbidden sqlite driver"; fi
grep -rn "node:sqlite" "$S" >/dev/null || fail "node:sqlite is not used"

echo "3.b: migrations carry no address, agent or timestamp columns"
if grep -rniE "\b(ip|address|user_agent|ua|timestamp|created_at_ms)\b" "$S/migrations"; then fail "forbidden column word in migrations"; fi

echo "3.b gate ok"
