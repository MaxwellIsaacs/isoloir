#!/usr/bin/env bash
# Gate for task 2.e: tally rules. Never calls gates/run.sh, npm test or npm run e2e.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail() { echo "2.e gate FAILED: $*" >&2; exit 1; }
D=packages/protocol/src/tally

echo "2.e: unit tests"
npx vitest run $D || fail "vitest"

echo "2.e: test titles present"
while IFS= read -r t; do
  grep -rqF -- "$t" $D --include=*.test.ts || fail "missing test title: $t"
done <<'TITLES'
single choice counts and finds the winner
single choice tie lists every tied option
multi choice respects max_picks and rejects duplicates
ranked: majority in round one ends immediately
ranked: elimination transfers to the next continuing preference
ranked: exhausted ballots leave the count and are reported
ranked: elimination tie is broken by first round count then highest index
ranked: matches a brute force reference on 500 random elections
spoiled ballots are counted as spoiled and in no option
counted plus spoiled equals ballots and tally is byte stable in canonical json
describeResult sentences contain no dashes or bars
TITLES

echo "2.e: purity"
bad=$(grep -rnE "from ['\"]node:|Math\.random|Date\.now" $D --include=*.ts | grep -v '\.test\.ts:' || true)
[ -z "$bad" ] || fail "impure code: $bad"

echo "2.e: tsx one-liner"
out=$(npx tsx -e "
import { tally } from './$D/index.ts';
const t = tally([{kind:'single',prompt:'q',options:['a','b']}], [[0],[0],[1],null], 5);
console.log(JSON.stringify([t.counted,t.spoiled,t.ballots,t.roll,t.questions[0].counts,t.questions[0].winner]));
")
[ "$out" = "[3,1,4,5,[2,1],[0]]" ] || fail "one-liner gave $out"
echo "2.e gate ok"
