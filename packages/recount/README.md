# sealed-recount

Checks a Sealed poll without trusting the server that ran it.

## Run it from a clone

```
nix develop
npm ci
npm run build
node packages/recount/dist/cli.js bundle.json
```

Input is a file path (no network needed), `-` for standard input, or a poll URL such as
`https://example.org/p/<id>`. A URL fetches `<origin>/api/polls/<id>/bundle` and
`<origin>/.well-known/sealed-key.json` and nothing else.

Options: `--key <base64url>` pins the server key, `--json` prints the report as JSON, `--quiet`
prints only the last line, `--threads <n>` sets the proof workers, `--version` prints the version
and circuit hashes.

Exit codes: 0 verified (a sealed bundle also exits 0), 1 verification failed, 2 usage or
unreadable input, 3 the recount tool failed its own self-test.

## What each step checks

- `format`: the file is a sealed bundle and its first entry is the poll.
- `chain`: every entry hash is right and each entry links to the one before.
- `checkpoint`: the signed checkpoint matches the last entry and the expected server key.
- `structure`: entries come in the order the rules allow.
- `circuit`: the poll names the same proof circuit this tool carries.
- `roll`: the voter roll is rebuilt and every ballot uses a root that already existed.
- `signatures`: every ballot and revote signature verifies.
- `proofs`: every ballot proof verifies.
- `nullifiers`: no nullifier is used twice.
- `seal_key`: the published seal key belongs to the poll.
- `decrypt`: every counted ballot decrypts or is marked spoiled.
- `tally`: the recount equals the tally the server signed.

## What a pass proves

It proves the published log is internally consistent, every counted ballot came from the roll
once, and the count is right.

It does not prove the server showed everyone the same log, or that the roll contains only real
people.
