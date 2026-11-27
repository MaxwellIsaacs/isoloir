# Sealed protocol v1, as implemented

This document describes the wire-level protocol that the code in this repository implements. It is
written so that someone can build an independent recount tool from it without reading the source.
Where the code differs from `docs/SPEC.md`, the code is described here and the difference is listed
at the end under "Deviations from the spec".

The source of truth for every rule below is `packages/protocol/src` (pure TypeScript, shared by
the server, the web app and the recount CLI) and `packages/zk` (the circuit artifact and the
Pedersen tree). File names are given so a reader can check.

## 1. Encodings

| Thing | Encoding | Code |
|---|---|---|
| Field element (BN254 scalar) | `0x` followed by 64 lowercase hex digits | `core/hash.ts` `isFieldHex` |
| SHA-256 digest | 64 lowercase hex digits, no prefix | `core/schema.ts` `Hex64` |
| Keys, signatures, ciphertexts, proofs | base64url without padding (`A-Z a-z 0-9 - _`) | `core/bytes.ts` `toB64u` |
| Times in the log | `YYYY-MM-DDTHH:MMZ` (minute) or `YYYY-MM-DDTHHZ` (hour), always UTC | `core/time.ts` |
| Poll id | 16 characters of lowercase Crockford base32 (`0-9 a-h j k m n p-t v-z`) | `core/ids.ts` |
| Key id | first 16 hex digits of `sha256(server_pk)` | `core/ids.ts` `keyIdOf` |

Canonical JSON, `canonical(x)` (`core/canonical.ts`):

- Object keys sorted by UTF-16 code unit, no whitespace, arrays in order.
- Only safe integers. No floats, no bigints, no `undefined` values, no sparse arrays, no lone
  surrogates. `-0` is written as `0`.
- Strings are written with `JSON.stringify`.
- The bytes hashed are the UTF-8 encoding of that text.

Every hash and signature over structured data uses `canonical`. A recount tool in another language
needs only a sorted-key JSON serialiser that matches these rules.

Tagged hash: `H(tag, ...parts) = SHA-256(utf8(tag) || 0x00 || part1 || part2 ...)`
(`core/hash.ts`). The tag is a short ASCII string such as `sealed/v1/scope`. The single zero byte
separates the tag from the data.

`toField(digest)`: take a 32-byte digest, set its first byte to `0x00`, write it as a field element.
The result has 248 significant bits and is always below the BN254 modulus
`21888242871839275222246405745257275088548364400416034343698204186575808495617`. The server also
refuses any field element in a ballot that is not below the modulus (`isBelowModulus`).

## 2. Identifiers and derivations

| Name | Derivation | Where it lives |
|---|---|---|
| `poll_id` | 80 random bits, Crockford base32, 16 characters. Chosen by the client. | URL path, log, bundle |
| `scope` | `toField(H("sealed/v1/scope", utf8(poll_id)))` | public input of every proof |
| `admin_secret` | 32 random bytes, made in the organiser's browser | manage link fragment `#k=`, browser vault. Never sent. |
| `admin_token` | `HKDF-SHA256(ikm = admin_secret, salt = utf8(poll_id), info = "sealed/v1/admin-token", 32)` | `Authorization: Bearer <base64url>` on admin requests |
| `admin_hash` | hex of `sha256(admin_token)` | poll entry, server database |
| `seal_sk` | `HKDF-SHA256(ikm = admin_secret, salt = utf8(poll_id), info = "sealed/v1/seal-key", 32)`, used as an X25519 secret key | organiser's browser; sent to the server only at close or unseal (organiser mode) or at creation (auto and live modes) |
| `seal_pk` | `x25519_public(seal_sk)` | poll entry |
| voter `secret` | `0x00` followed by 31 random bytes, one per poll per browser | browser vault |
| `commitment` | `pedersen([secret])`, hash index 0 | join entry (the roll) |
| `nullifier` | `pedersen([secret, scope])`, hash index 0 | ballot entry, public input |
| ballot key `(bk_sk, bk_pk)` | fresh Ed25519 pair per poll per browser | `bk_pk` in the ballot entry |
| `signal` | `toField(H("sealed/v1/ballot-key", bk_pk))` where `bk_pk` is the 32 raw key bytes | public input, never on the wire |
| invite token | 16 random bytes, base64url in the voter link fragment `#i=` | the server stores and logs only `sha256(token)` as hex |
| server key | Ed25519 pair, made on first start, `server-key.json` in the data directory, mode 0600 | published at `/.well-known/sealed-key.json` |

`pedersen` is the Barretenberg Pedersen hash of `@aztec/bb.js` 5.3.0 with `hashIndex: 0`, the same
function as Noir's `std::hash::pedersen_hash`. Inputs are field elements. The output is a field
element. See `packages/zk/src/common/zk.ts`.

## 3. The circuit `sealed_ballot`

Source: `circuits/sealed_ballot/src/main.nr`. Compiled with Noir 1.0.0 (`@noir-lang/noir_wasm`),
proved and verified with UltraHonk from `@aztec/bb.js` 5.3.0. The artifact and its hashes are
committed in `packages/zk/artifacts/`:

```
bytecode_sha256  3c46083d589ba6b8e78e5ab8fe72d0def8b10dea008019fc87e497f5cbe5e940
vk_sha256        a5ddfaf901c71fe11566b8702ce9c54a4bdf29dab42d3f2f7bb1f5140e33b251
```

```
private: secret: Field, leaf_index: u32, merkle_path: [Field; 16]
public:  voter_root: Field, scope: Field, nullifier: Field, signal: Field
asserts: root(pedersen([secret]), leaf_index, merkle_path) == voter_root
         nullifier == pedersen([secret, scope])
         signal * signal == signal * signal
```

Public inputs, in order: `[voter_root, scope, nullifier, signal]`. The last assertion does no
arithmetic work. It exists so that `signal` is a constrained public input. A proof made for one
`signal` does not verify for another (test `8.a a proof for one signal does not verify for
another`).

A proof is exactly 14,656 bytes (`packages/zk/artifacts/selftest.json`). The server refuses any
other length before it touches the verifier.

The roll tree (`packages/zk/src/common/merkle.ts`): depth 16, 65,536 leaves, empty leaf `0x00..00`,
node `pedersen([left, right])` with hash index 0. Leaf `i` is the commitment of the `i`-th `join`
entry in log order, counting from 0. The root after each join is part of the root history. The
empty-tree root is not in the history: a ballot cannot name it.

## 4. Credential and ballot

The proof does not depend on the choice. It authorises a ballot key.

1. On page load the browser joins the roll with its commitment, downloads the whole roll
   (`GET /api/polls/:id/roll`, never a single path), builds the tree locally, and proves
   `{voter_root, scope, nullifier, signal}` in a web worker. This is the credential
   `{root, nullifier, bk_pk, proof}`.
2. On tap the browser encrypts the answers to `seal_pk` and signs the ciphertext with `bk_sk`.

Plaintext (`crypto/index.ts` `encodeAnswers`):

- Text: `{"v":1,"answers":[...]}` with no spaces. One answer per question, in question order.
  single: an option index. multi: an array of option indices in strictly ascending order.
  ranked: an array of distinct option indices in preference order.
- Padding: the UTF-8 text is placed in a buffer of `max(512, ceil(len / 512) * 512)` bytes filled
  with spaces (`0x20`). The decoder strips trailing spaces and requires the result to re-encode to
  the same text.

Sealed box (`seal`):

```
e_sk    = 32 random bytes            e_pk = x25519_public(e_sk)
shared  = x25519(e_sk, seal_pk)      (an all-zero shared secret is refused)
key     = HKDF-SHA256(ikm = shared, salt = e_pk || seal_pk, info = "sealed/v1/box", 32)
nonce   = 24 random bytes
ct      = e_pk (32) || nonce (24) || XChaCha20-Poly1305(key, nonce, plaintext) (len + 16)
```

A ciphertext of a 512-byte plaintext is 584 bytes. The server accepts `ct` only when
`(len(ct) - 72) % 512 == 0` and `512 + 72 <= len(ct) <= 8192 + 72`.

Signature: `sig = ed25519_sign(bk_sk, H("sealed/v1/ballot", utf8(poll_id), ct))`. The signed
message is the 32-byte tagged digest, not the ciphertext itself.

Ballot body: `{root, nullifier, bk_pk, proof, ct, sig}`.
Revote body (only if the poll allows it): `{nullifier, ct, sig}` signed by the same `bk_sk`. No new
proof.

## 5. The log

Each poll has one append-only log. Entry shape (`log/index.ts` `entryHash`):

```
{ "seq": n, "type": T, "body": {...}, "prev": <hash of entry n-1, or 64 zeros>, "hash": h }
h = sha256(canonical({seq, type, body, prev}))
```

Note that `hash` is not part of the hashed object. `prev` of entry 0 is 64 `0` characters.

| type | body | rules |
|---|---|---|
| `poll` | `{v: 1, poll_id, def, seal_pk, admin_hash, invites?, created, key_id, circuit: {noir, bb, bytecode_sha256, vk_sha256}}` | always and only seq 0. `invites` is an array of `sha256(token)` hex strings, present only for invite polls, and its length equals `def.max_voters` |
| `join` | `{commitment, invite?}` | leaf index = number of earlier joins. `invite` present only for invite polls |
| `ballot` | `{root, nullifier, bk_pk, proof, ct, sig}` | |
| `revote` | `{nullifier, ct, sig}` | only when `def.revote` is true and the nullifier has a ballot |
| `close` | `{closed: "YYYY-MM-DDTHH:MMZ", reason: "organiser" or "deadline"}` | at most one |
| `unseal` | `{seal_sk}` | at most one; before `close` only in a live poll, and then at seq 1 |
| `tally` | `{roll, ballots, counted, spoiled, questions: [...]}` | at most one, after `unseal` |

`def` = `{questions: [{kind: "single" or "multi" or "ranked", prompt, options: [...], max_picks?}],
eligibility: "link" or "invite", max_voters, results: "sealed" or "live", unseal: "organiser" or
"auto", closes?: "YYYY-MM-DDTHH:MMZ", revote: boolean}`. All objects are strict: an unknown key is
rejected.

Limits (`core/schema.ts` `LIMITS`): 1 to 10 questions, prompt 1 to 280 characters, 2 to 20 options
of 1 to 120 characters, `max_picks` only on multi questions and at most the option count,
`max_voters` 2 to 65,536 (default 500 for link polls in the web app; for invite polls it must equal
the invite count, at most 2,000).

No entry carries a per-entry time. The only times are the minute-rounded `created`, `closes` and
`closed`, and the hour-rounded checkpoint `at`.

Key custody by mode:

- `results: "sealed"`, `unseal: "organiser"` (default): the server never has `seal_sk` until the
  organiser's browser sends it with the close request, or later with an unseal request.
- `unseal: "auto"`: `seal_sk` is sent at creation and held by the server in its database (column
  `escrow_sk`). At the deadline, or when the organiser closes, the server appends `close`, `unseal`,
  `tally` and clears the escrow.
- `results: "live"`: `seal_sk` is sent at creation and the `unseal` entry is appended at seq 1,
  right after `poll`. The key is public from the start.

### Checkpoint

Issued on every append and returned with every response that changes the log:

```
{ poll_id, size, head, at: "YYYY-MM-DDTHHZ", key_id, sig }
sig = ed25519_sign(server_sk, H("sealed/v1/checkpoint", utf8(canonical({poll_id, size, head, at}))))
```

`size` is the number of entries, `head` the hash of the last entry. The signed message is the
32-byte tagged digest. `verifyCheckpoint` also requires `key_id == keyIdOf(server_pk)`.

### Receipt

Returned for every join and ballot: `{poll_id, seq, hash, checkpoint}`. `checkReceipt`
(`log/index.ts`) compares a receipt with a later download of the log and a later checkpoint and
reports one of: `bad_signature`, `log_shrank`, `entry_missing`, `entry_changed`, `log_rewritten`.
`checkConsistency(older, newer, entries)` checks that an older checkpoint's head is the hash of
entry `older.size - 1` in the newer log.

### Server log

A second hash chain with `poll_id = "_server"`. Entries are
`{seq, type: "head", body: {poll: sha256(poll_id) as hex, size, head}, prev, hash}`, hashed the
same way, with their own checkpoints. A head entry is appended when a poll's log gains a `poll`,
`close` or `tally` entry. It never contains a poll id or a question. Read it with `GET /api/log`.

## 6. Server acceptance rules

Every request body is at most 64 KB and must be `application/json`. All schemas are strict.

Join (`services/polls/index.ts`): the poll exists; the commitment is a field element below the
modulus; the poll is open and its deadline has not passed (`410 closed`); for an invite poll the
token hashes to an unused invite (`403 invite_required` for missing, malformed or unknown tokens,
`409 invite_used` for a reused one); the commitment is new (`409 duplicate_commitment`); the roll
is below `max_voters` (`409 roll_full`). The response carries the leaf index and a receipt.

Ballot (`services/ballots/intake.ts`), in this order, fail closed:

1. Poll exists (`404 not_found`), is open and before its deadline (`410 closed`).
2. `proof` decodes to exactly 14,656 bytes, `bk_pk` to 32, `sig` to 64, `ct` to a valid size
   (section 4), `root` and `nullifier` are field elements below the modulus (`400 bad_request`).
3. `root` is in the poll's root history: the root after some join (`400 unknown_root`).
4. `nullifier` has not been seen (`409 duplicate_nullifier`).
5. `sig` verifies under `bk_pk` over `H("sealed/v1/ballot", utf8(poll_id), ct)`
   (`400 invalid_signature`).
6. The proof verifies with public inputs `[root, scope, nullifier, signalOf(bk_pk)]`
   (`400 invalid_proof`). If the verifier throws, `503 verifier_unavailable` and nothing is written.
7. Only then: one SQLite transaction appends the entry, records the nullifier and signs the
   checkpoint. The database is written before any in-memory state changes.

Revote: poll open; `def.revote` true (`400 bad_request` otherwise); a `ballot` with this nullifier
exists (`404 not_found`); `sig` verifies under that ballot's `bk_pk` (`400 invalid_signature`).

There is no code path that appends a ballot without a successful proof verification: no stub, no
environment switch, no test mode (`packages/server/src/services/ballots/intake.test.ts` reads the
source and checks this; `packages/server/src/security/fail-closed.test.ts` checks it over HTTP).

At start the server loads the committed artifact, checks its hashes, builds the verifier and runs a
self-test (a known-good proof verifies, a tampered copy is rejected). On any failure the process
exits non-zero before it listens. Verification runs outside any database transaction and outside
any lock, at most `SEALED_VERIFY_CONCURRENCY` (default 2) at a time; up to
`SEALED_VERIFY_QUEUE_MAX` (default 200) wait, the rest get `503 verifier_unavailable`.

Close and unseal (`services/lifecycle/index.ts`): admin requests carry
`Authorization: Bearer <admin_token base64url>`; the server hashes it and compares in constant time
with `admin_hash` (`401 unauthorized`). Close appends `close` once; a `seal_sk` in the body must
derive to `seal_pk` (`400 bad_request` otherwise) and then triggers `unseal` and `tally`. Unseal
before close is `409 not_closed`. A poll with a `closes` deadline is closed by a scheduler that runs
every 20 seconds with `reason: "deadline"`.

## 7. Tally rules

`tally/index.ts` and `bundle/index.ts` `computeTally`. The server and every recount call the same
function.

- The ciphertext that counts per nullifier is the one in its `ballot` entry, replaced by the last
  `revote` for that nullifier whose signature verifies under the ballot's `bk_pk`, when
  `def.revote` is true. Ballots are processed in first-ballot order.
- A ciphertext that does not open, does not parse, has `v != 1`, is not in canonical form, has the
  wrong number of answers, or has any answer out of range for its question is `spoiled`. A spoiled
  ballot counts in `ballots` and `spoiled`, not in any option and not in `counted`.
- Answer validity per kind: single is an integer in `[0, n)`. multi is a strictly ascending array
  of integers in `[0, n)` with at most `max_picks` (default n) items. ranked is an array of 1 to n
  distinct integers in `[0, n)`; a partial ranking is allowed.
- single and multi: `counts[i]` is the number of ballots that picked option `i`. `winner` is every
  index with the highest count, or `[]` when every count is 0.
- ranked (instant runoff): `counts` is the first-preference count per option. Rounds: each round
  counts every continuing ballot for its highest continuing preference. Ballots with no continuing
  preference are `exhausted`. If the top option has more than half of the non-exhausted ballots, or
  only one option continues, or every continuing option has the same count, the round ends with
  `eliminated: null` and `winner` is the set of leaders. Otherwise the option with the fewest
  votes is eliminated. Tie for fewest: the one with the fewest first-preference votes; still tied:
  the highest option index. Each round is reported as `{counts, eliminated, exhausted}` where
  `counts[i]` is `null` for an eliminated option.
- Output: `{roll, ballots, counted, spoiled, questions: [{kind, counts, winner, rounds?}]}`.
  `roll` is the number of join entries.

## 8. The bundle and the recount

`GET /api/polls/:id/bundle` returns

```
{ format: "sealed-bundle/v1", poll_id, entries: [...], checkpoint, server_key: {key_id, pk} }
```

`verifyBundle` (`bundle/index.ts`) runs twelve steps in this order and stops at the first failure.
The CLI prints one line per step.

| # | step | what is checked |
|---|---|---|
| 1 | `format` | the JSON matches the strict bundle schema; entry 0 is `poll`; its `poll_id` equals the bundle's |
| 2 | `chain` | every `seq` is consecutive from 0, every `prev` is the previous `hash`, every `hash` recomputes |
| 3 | `checkpoint` | `server_key.pk` decodes; if a key was expected it matches; `checkpoint.poll_id` is the bundle's; `key_id` equals `server_key.key_id` and the poll entry's `key_id`; the signature verifies; `size` equals the entry count; `head` equals the last hash |
| 4 | `structure` | the entry order rules of section 5 (`structureErrors`) |
| 5 | `circuit` | the four circuit fields of the poll entry equal the recounter's own artifact |
| 6 | `roll` | the tree is rebuilt from the join commitments; every ballot's `root` was the root after some earlier join |
| 7 | `signatures` | every `ballot` and `revote` signature verifies under the ballot key of its nullifier |
| 8 | `proofs` | every ballot proof verifies with `[root, scopeOf(poll_id), nullifier, signalOf(bk_pk)]` |
| 9 | `nullifiers` | no nullifier appears in two ballot entries |
| 10 | `seal_key` | if there is an `unseal` entry, `x25519_public(seal_sk) == seal_pk` |
| 11 | `decrypt` | every counting ciphertext is opened; spoiled ballots are counted |
| 12 | `tally` | `canonical(computed)` equals `canonical(tally entry body)`, when a tally entry exists |

Without an `unseal` entry the recount stops after step 9 and reports `sealed: true`.

CLI: `sealed-recount <bundle.json | https://origin/p/<id> | -> [--key <pk>] [--json] [--quiet]
[--threads <n>]`. Exit codes: 0 verified, 1 verification failed, 2 usage or unreadable input, 3 the
recount tool itself failed its self-test. `--version` prints the circuit hashes. The same code runs
in the browser at `/p/:id/verify`.

## 9. HTTP API

JSON under `/api`. Errors are `{error: {code, message}}`. The message names a failing field path,
never a value.

| Method and path | Body or auth | Success |
|---|---|---|
| `POST /api/polls` | `{poll_id, def, seal_pk, admin_hash, seal_sk?, invites?}`; `seal_sk` required when `results: "live"` or `unseal: "auto"`, forbidden otherwise | `201 {poll_id, checkpoint}` |
| `GET /api/polls/:id` | | `{poll: {poll_id, def, seal_pk, status, roll_size, ballot_count, seal_sk?}, checkpoint}`; status `open`, `closed` or `unsealed`; `seal_sk` present once the key is public |
| `GET /api/polls/:id/roll` | | `{commitments: [...], root}`, the whole roll |
| `POST /api/polls/:id/join` | `{commitment, invite_token?}` | `201 {index, receipt}` |
| `POST /api/polls/:id/ballots` | ballot body | `201 {receipt}` |
| `POST /api/polls/:id/revotes` | `{nullifier, ct, sig}` | `201 {receipt}` |
| `POST /api/polls/:id/close` | `Authorization: Bearer <admin_token>`, `{seal_sk?}` | `{status, checkpoint}` |
| `POST /api/polls/:id/unseal` | admin, `{seal_sk}` | `{status, checkpoint}` |
| `GET /api/polls/:id/admin` | admin | `{invites: [{hash, joined}], roll_size, ballot_count}` |
| `GET /api/polls/:id/results` | | sealed: `{status, ballot_count, roll_size}`; unsealed: plus `{tally, checkpoint}` |
| `GET /api/polls/:id/entries?from=&limit=` | | `{entries, checkpoint}`, `limit` at most 500 |
| `GET /api/polls/:id/bundle` | | the bundle |
| `GET /api/polls/:id/events` | Server-Sent Events | `state` events with `{status, roll_size, ballot_count}`, a keepalive comment every 25 s |
| `GET /api/log?from=&limit=` | | `{entries, checkpoint}` of the server log |
| `GET /.well-known/sealed-key.json` | | `{key_id, pk, alg: "ed25519"}` |
| `GET /api/health` | | `{ok, verifier, circuit}`; `verifier` is `"ready"` only after the self-test |

Any other `/api/*` path answers `404 {error: {code: "not_found"}}`.

Error codes (`core/errors.ts` `ERROR_CODES`):

| code | status | when |
|---|---|---|
| `bad_request` | 400 | a body fails its schema, a field has the wrong length, a wrong seal key, revote on a poll that forbids it |
| `invalid_proof` | 400 | the proof does not verify |
| `invalid_signature` | 400 | the ballot or revote signature does not verify |
| `unknown_root` | 400 | the ballot root was never a root of this poll |
| `unauthorized` | 401 | missing or wrong admin token |
| `not_found` | 404 | no such poll, no ballot for a revote's nullifier, unknown API path |
| `poll_exists` | 409 | `POST /api/polls` with an id already in use |
| `duplicate_nullifier` | 409 | a second ballot with the same nullifier |
| `duplicate_commitment` | 409 | a second join with the same commitment |
| `invite_used` | 409 | the invite was already used |
| `invite_required` | 403 | an invite poll join without a valid invite token |
| `roll_full` | 409 | the roll has `max_voters` entries |
| `closed` | 410 | join, ballot or revote after close or after the deadline |
| `not_closed` | 409 | unseal while the poll is open |
| `too_large` | 413 | request body over 64 KB |
| `rate_limited` | 429 | with a `Retry-After` header in seconds |
| `verifier_unavailable` | 503 | the verifier threw or its queue is full |

Two more codes appear on the wire but are not in `ERROR_CODES`: `415 unsupported_media_type`
(a POST body that is not `application/json`) and `503 unavailable` (more than 2,000 open event
streams).

Rate limits (`middleware/limits.ts`), per client key, defaults: 10 poll creations per hour, 60
joins per hour and 10 per poll per hour, 60 ballots and revotes per hour, 120 admin requests per
hour, 600 API reads per minute. The client key is `HMAC-SHA256(k, address)` with `k` random per
process and never stored. The address is the socket peer, or the first `X-Forwarded-For` entry when
`SEALED_TRUST_PROXY=1`.

Response headers on every response: `Content-Security-Policy` (self only, `wasm-unsafe-eval` for
the prover, `worker-src 'self' blob:`, `img-src 'self' data:`, no inline script, no other origin),
`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`,
`Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `Permissions-Policy` denying camera, microphone, geolocation,
payment, usb and interest-cohort. API responses add `Cache-Control: no-store`.

## 10. Worked example

All values come from `fixtures/bundles/single-5.json`, a poll with one single-choice question,
five joins, five ballots, close, unseal and tally (14 entries). Every hash below can be reproduced
with `sha256sum` on the canonical text shown. Write the text to a file without a trailing newline
(`printf '%s' '<text>' | sha256sum`).

Poll: `a1b2c3d4e5f6g7h8`. Server key: `EurBOIDNBTIRENlzZ1_p_ueZD1G9tIB-9nk-nw0pqB4` (32 bytes,
hex `12eac13880cd05321110d973675fe9fee7990f51bdb4807ef6793e9f0d29a81e`), so
`key_id = sha256(pk)[0:16] = a4922ee234ffb63e`.

`scope = toField(H("sealed/v1/scope", "a1b2c3d4e5f6g7h8"))`
`= 0x00831356e7444c0dd3ef511f24891ae672ca1aeba93a81fd9a3b3bd5b60d8b84`.

### Entry 0, the poll entry

Canonical text hashed (one line, no spaces):

```
{"body":{"admin_hash":"1c8d595fcfad5b5d1bccfe799ede57c7cf6846300c4d8b832b8af58cd5c77472","circuit":{"bb":"5.3.0","bytecode_sha256":"3c46083d589ba6b8e78e5ab8fe72d0def8b10dea008019fc87e497f5cbe5e940","noir":"1.0.0","vk_sha256":"a5ddfaf901c71fe11566b8702ce9c54a4bdf29dab42d3f2f7bb1f5140e33b251"},"created":"2026-01-15T12:34Z","def":{"eligibility":"link","max_voters":50,"questions":[{"kind":"single","options":["Noodles","Tacos","Pizza"],"prompt":"Where shall we eat?"}],"results":"sealed","revote":false,"unseal":"organiser"},"key_id":"a4922ee234ffb63e","poll_id":"a1b2c3d4e5f6g7h8","seal_pk":"wgqTyyTryN1zkJOiURgecATZPTrLeLgy63KOPx9CPyc","v":1},"prev":"0000000000000000000000000000000000000000000000000000000000000000","seq":0,"type":"poll"}
```

```
hash(0) = 22e3a022ac28a1629a94c3901da88d09bbb534f4b8598b761a66d318fa07afe2
```

Note the key order: `body` before `prev` before `seq` before `type`, and inside `body` the keys
sorted the same way. The `hash` field is not part of the text.

### Entry 1, the first join

```
{"body":{"commitment":"0x1a7c6a9b62ed44a585d1d614dc2f4886a9054ff162390934da5ea49506d42cf5"},"prev":"22e3a022ac28a1629a94c3901da88d09bbb534f4b8598b761a66d318fa07afe2","seq":1,"type":"join"}
```

```
hash(1) = 9d053f9c7721d420cf9d1f4e25213da6e06e6f5f0ec99524116645da76dd0cfd
```

This commitment is leaf 0 of the tree. Entry 2 is the second join
(`0x0aacacc5e5a62221f5945dd549a04b504e19b85134c9aef60e25bfa4c3e28578`, leaf 1), hash
`fc314687c9fdec11f6a5ed5dede3664b24e2519a5f415e1cadd48a232e57139a`.

### Entry 3, the first ballot

Body fields (the proof is 19,542 base64url characters, 14,656 bytes; the ciphertext 779 characters,
584 bytes; both are in the fixture file):

```
root       0x048f6398c114284cbc87be670fddedeb3e6d547218e5943af8061380d615cccd
nullifier  0x19d60f16a66c746089d5e9d7a204978a9100d52aefa45c45d86d046153282f13
bk_pk      fO1W_NN3m8aMlowfMvE4m1thP_ZNSLiAJL3LbQEwWEI
proof      AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA... (see the file)
ct         w5Unzo-THLEX-TAjJWFmlFFvGAVPvxDGO41zOvAU... (see the file)
sig        Lljk340oJStjFq6WCGi1LvWv0KiWkYuCTC19pAW-wc7hr2H3gcFO_JNQvQ4MKpsR7AEkXHFESUxNbNqygdhcCg
prev       fc314687c9fdec11f6a5ed5dede3664b24e2519a5f415e1cadd48a232e57139a
```

Canonical text: `{"body":{"bk_pk":"...","ct":"...","nullifier":"...","proof":"...","root":"...","sig":"..."},"prev":"fc31...139a","seq":3,"type":"ballot"}`
with the full strings substituted.

```
hash(3) = a34f1541ab1d5490abda3fcba656a81658252c0bdd82c75beb7d7479eb3653e4
```

Checks a recount makes on this entry:

- `root` is the root of the tree after two joins (leaves 0 and 1), so it is in the root history.
- `signal = toField(H("sealed/v1/ballot-key", bk_pk bytes))`
  `= 0x00c0ba18e1d6f4f7b06dcb91da826ca935ad8eb7fcff54833966582e92d58f84`.
- The signature message is `H("sealed/v1/ballot", "a1b2c3d4e5f6g7h8", ct bytes)`
  `= de520a8c3d919425a1b14c2a5696c4afb3f8126d67dfc438fb76abc9a49fa3c3`, and `sig` verifies
  under `bk_pk` over it.
- The proof verifies with public inputs `[root, scope, nullifier, signal]` as listed above.

### Entries 11 to 13

```
seq 11 close   {"closed":"2026-01-15T12:34Z","reason":"organiser"}
               hash 22c07b4ad7afc4cc4b9460fb7379f6c95f5a9d5944714678f4bc0483e8164f94
seq 12 unseal  {"seal_sk":"Rkz_7fFs4cIZqiysyj8awyYnnfdfQKSs4-xN0Kqwcxc"}
               hash 0a2858ada3feb0279be3ef90422d406fd75d3391b52971bab303fa64b0e99ca2
seq 13 tally   {"roll":5,"ballots":5,"counted":5,"spoiled":0,"questions":[{"kind":"single","counts":[3,1,1],"winner":[0]}]}
               hash 46a5029e803064bdb0e357e3c260d01fe25304bca5578ba2887071fc8611af86
```

Canonical text of entry 13:

```
{"body":{"ballots":5,"counted":5,"questions":[{"counts":[3,1,1],"kind":"single","winner":[0]}],"roll":5,"spoiled":0},"prev":"0a2858ada3feb0279be3ef90422d406fd75d3391b52971bab303fa64b0e99ca2","seq":13,"type":"tally"}
```

`x25519_public(seal_sk)` equals `seal_pk` from entry 0. Opening the five ciphertexts with
`seal_sk` gives `{"v":1,"answers":[0]}` three times, `[1]` once and `[2]` once, padded with spaces
to 512 bytes. Noodles wins with 3 of 5 ballots.

### The checkpoint

```
{"poll_id":"a1b2c3d4e5f6g7h8","size":14,"head":"46a5029e803064bdb0e357e3c260d01fe25304bca5578ba2887071fc8611af86","at":"2026-01-15T12Z","key_id":"a4922ee234ffb63e","sig":"8yt7FxAvGQvcT-qp6dDQiVY59VmuApDJ-6gM4ILQlV7CMQ8YEzgKca7DhejVi8voeUrD8J9V0baXiKU6UkYMCQ"}
```

Signed text (canonical, four fields, `key_id` and `sig` left out):

```
{"at":"2026-01-15T12Z","head":"46a5029e803064bdb0e357e3c260d01fe25304bca5578ba2887071fc8611af86","poll_id":"a1b2c3d4e5f6g7h8","size":14}
```

Signed message: `H("sealed/v1/checkpoint", utf8(that text))`
`= 7b59f6b1192a3387edcdaeca089d963571bf230998793241a041d1b42ed68264`.
The Ed25519 signature `sig` verifies under the server key over this 32-byte digest. `size` is 14,
the entry count, and `head` is `hash(13)`.

The server log entry for this poll's tally carries `poll = sha256("a1b2c3d4e5f6g7h8")`
`= e116b146089ce6f65d25ad7c86390e27e58df6bc1e8ff9805c8e8c713507526d`, never the id itself.

## 11. Deviations from the spec

The code is the ground truth. These are the places where `docs/SPEC.md` and the implementation
differ, so that a reader of the spec is not misled.

1. Two HTTP error codes exist beyond the spec's list: `415 unsupported_media_type` for a POST body
   that is not JSON, and `503 unavailable` when more than 2,000 event streams are open. Neither is
   in `ERROR_CODES`.
2. An `admin` rate limit bucket (120 per hour, `SEALED_LIMIT_ADMIN`) covers close, unseal and the
   admin view. The spec lists no admin limit. `SEALED_VERIFY_QUEUE_MAX` (default 200) is
   configurable; the spec gives 200 as a constant. `SEALED_WEB_DIR` selects the built web app
   directory. `CRS_PATH` (a `bb.js` variable) selects the proving reference string cache.
3. `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: no-store` on API responses are
   sent in addition to the headers the spec lists.
4. Ranked tally: a round also ends when every continuing option has the same count (all leaders
   tie), and `winner` then lists all of them. The spec only names the majority stop. The `counts`
   field of a ranked question holds first-preference counts. A partial ranking (fewer than all
   options) is a valid answer.
5. Multi answers must be strictly ascending (the spec says ascending). A repeated index spoils the
   ballot.
6. Plaintext padding has a floor of 512 bytes (`max(512, ...)`), and the server bounds `ct` to
   between 584 and 8,264 bytes in steps of 512.
7. The proof length is pinned to the committed self-test vector (14,656 bytes) and checked before
   verification.
8. The recount CLI has exit codes 2 (usage or unreadable input) and 3 (self-test of the tool
   failed) beyond the spec's 0 and 1, and accepts a poll URL or `-` for stdin as input.
9. An invite join with a missing, malformed or unknown token always answers `403 invite_required`;
   the server does not distinguish the three cases.
10. The `bundle` route returns the bundle for any poll state; a sealed poll's recount stops after
    step 9 and reports `sealed: true` rather than failing.
11. Close with a `seal_sk` that does not match the poll's `seal_pk` is refused with
    `400 bad_request` and changes nothing; the spec does not say what happens.
12. The scheduler that closes deadline polls runs every 20 seconds; a join or ballot that arrives
    after the deadline minute but before that tick is refused with `410 closed` anyway, because
    intake compares the clock with `closes` itself.
