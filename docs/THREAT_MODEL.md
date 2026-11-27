# Sealed threat model

This document says what Sealed protects, against whom, and what it does not protect. It is written
with the same honesty as the `/honest` page in the app. Every "cannot" names the mechanism and the
test that checks it. Every "can" is stated plainly.

Sealed is a trust-the-organiser anonymous poll with a tamper-evident log. It is not a blockchain.
One operator runs one server. The cryptography makes some kinds of cheating impossible and other
kinds detectable. It does not make the operator honest.

Test titles follow the word "test:" in backticks. Unit and security tests live under
`packages/server/src/security/` and next to the code; browser tests live in `e2e/`.

## 1. Assets

| Asset | Why it matters |
|---|---|
| The choice on each ballot | The thing a voter does not want linked to them |
| The link between a voter and their ballot | Anonymity. Broken by network metadata, not by the protocol |
| The roll (who may vote) | A padded roll means fake votes |
| The tally | Must equal a recount of the published log |
| The log and its signed head | The record anyone can check |
| The organiser's admin secret and seal key | Control of the poll; the seal key opens every ballot |
| The server signing key | Receipts and bundles are trusted because of it |
| A voter's ballot secret and receipt | Needed to change a vote and to prove a receipt is theirs |

## 2. Actors

### 2.1 Voter

Can:

- Vote once per browser on a link poll, and once per invite on an invite poll.
- Show anyone how they voted. Sealed has no coercion resistance. See section 4.
- Download the whole log, every proof included, and recount it.
- Keep a signed receipt and later check that their ballot is still in the log.
- Vote again from a second browser on a link poll. This is the per-browser limit of section 7.

Cannot:

- Vote twice with the same secret. The nullifier `pedersen([secret, scope])` is public and the
  server refuses a repeat. The recount refuses it too.
  test: `8.a 200 random and mutated ballots never produce a 201`,
  test: `7.a the same browser clearing its vault and voting again is refused only by the roll rules, and a replayed ballot request is refused with duplicate_nullifier`,
  test: `3.g voting twice shows the same nullifier refused`.
- Vote without being on the roll. The proof binds the ballot to a leaf of the published tree.
  test: `8.a a garbage proof is refused over http and the log does not grow`.
- Vote with a forged or replayed credential for another ballot key. The `signal` public input is
  `toField(H("sealed/v1/ballot-key", bk_pk))` and is constrained in the circuit.
  test: `8.a a proof for one signal does not verify for another`,
  test: `3.c a tampered signal is rejected in the browser`.
- Learn how anyone else voted before the poll is opened. Ballots are encrypted to the seal key.
  test: `8.a results expose no tally and no per option data while sealed`.

### 2.2 Organiser

Can:

- Decide who gets the link or an invite. Sealed proves that a ballot came from someone on the
  roll. It cannot tell whether the right people are on the roll. See `organiser_controls_roll`.
- Hold the only copy of the seal key in the default mode, and so decide when results open.
- Lose the admin secret. There is no recovery. The manage page says so and offers an organiser file.
- Read every ballot early in automatic or live mode, together with the server. See section 3.
- Close the poll at any time.

Cannot:

- Read a single ballot before close in the default mode without the server's help. The server
  holds only ciphertexts and the organiser holds only the key.
  test: `8.a the server never stores or sees a plaintext choice before unseal in organiser mode`.
- Change the tally after it is published. The tally entry is in the signed chain and a recount
  recomputes it from the ciphertexts.
  test: `8.a the tally equals a recount for 30 random small polls`,
  test: `5.f a bundle with a changed tally fails at the tally step`.
- Link a ballot to a voter through the protocol. The roll holds commitments, the ballot holds a
  nullifier, and the circuit is the only thing that connects them.
- Add voters after a link is shared without it showing. Every join is a public log entry.
  test: `8.a the roll is public and the bundle root history matches it`.

### 2.3 Server operator

The operator is trusted to order and store entries honestly, and to keep the signing key safe.
What the operator can do anyway:

Can:

- Refuse service, drop requests, or shut the server down.
- Drop a ballot before it is appended. The voter would see an error and no receipt.
- Pad the roll of a link poll with fake joins and cast ballots for them. The roll is public, so
  the organiser and voters can see a roll that is larger than the group, but nobody can tell
  which commitments are fake.
- Correlate the join request and the ballot request of one browser by network address and timing.
  Sealed does not store addresses, but it cannot prove that to you. See `network_correlation`.
- Show different logs to different people. See `split_view` in section 6.
- Read every ballot early in automatic or live mode. See `server_held_key`.
- Count ballots as they arrive, but not read them, in the default mode.

Cannot:

- Accept a ballot with a bad proof, in any configuration. There is no stub, no switch, no
  "verifier unavailable, accepting" path. The process refuses to start if the artifact or the
  self-test fails.
  test: `8.a a server whose circuit artifact is corrupt exits non zero and never accepts a connection`,
  test: `8.a a server whose self test vector is tampered exits non zero`,
  test: `8.a there is no environment variable that turns verification off`,
  test: `8.a source audit: no stub verifier, no always true branch`,
  test: `8.a with PATH empty and HOME unset the server still starts with a ready verifier or refuses to start, and never starts unverified`.
- Read a ballot before the organiser sends the seal key, in the default mode.
  test: `8.a the server never stores or sees a plaintext choice before unseal in organiser mode`.
- Rewrite, reorder or remove an entry without breaking the chain under its own signed head.
  Anyone with the bundle sees it.
  test: `8.a a rewritten entry is detected by verifyChain and by the recount`,
  test: `5.f a broken chain fails before any proof is checked`,
  test: `6.b a tampered log response is flagged with the bad position`.
- Drop a ballot after issuing its receipt without the voter being able to show it. The receipt
  carries the entry hash and a signed checkpoint that covers it.
  test: `8.a a voter holds a signed receipt and a dropped ballot is detected by checkReceipt`,
  test: `5.f each receipt failure has its own message`.
- Publish a tally that differs from the ciphertexts. The recount recomputes it.
  test: `8.a every accepted ballot is downloadable with its proof and re-verifies outside the server`,
  test: `5.f REAL an honest bundle recounts in the browser and matches the signed result`.
- Hide the proofs or the roll. Both are in every bundle.
  test: `8.a the roll is public and the bundle root history matches it`.
- Learn a choice from the ciphertext length. Every plaintext is padded to 512 bytes.
  test: `8.a ciphertext length is identical for every choice of a single question poll`.
- Keep the service in a state where memory and disk disagree.
  test: `8.a a failed database write leaves memory and disk in agreement`,
  test: `8.a the server survives SIGKILL at a random moment during 30 appends and restarts consistent`.

### 2.4 Network observer

Someone who can see traffic between a voter and the server, after TLS (the reverse proxy, the
tunnel provider) or on the server's own network.

Can:

- See which addresses talk to the server and when, and the size of each request.
- Infer that an address joined a poll and later cast a ballot, from the sequence of request sizes.
- Tie a join and a ballot from the same address to the same person. This is the correlation of
  `network_correlation`. Sealed reduces it by keeping no per-entry times in the log and by having
  the browser download the whole roll instead of one path.
  test: `8.a there is no per slot path endpoint`.

Cannot:

- Read the choice. It is encrypted to the seal key before it leaves the browser.
  test: `4.c the ballot request carries ciphertext and no plaintext choice`.
- Learn the poll's question from the server log. The server log carries `sha256(poll_id)`,
  never the id or the question.
  test: `6.b the log page shows no poll id and no question text`.

### 2.5 Outsider with the link

Anyone who was given or found a link poll's URL.

Can:

- Vote once per browser they control. The id is the capability. This is the point of a link poll
  and also its weakness. See `per_browser`.
- Read the question, the roll size, the ballot count and, after opening, the results.
- Download the bundle and recount it.

Cannot:

- Vote more than the per-poll join limit allows from one network address per hour (10 joins per
  poll). This is a brake, not a wall.
  test: `8.a one client cannot fill a link poll: the per poll join limit stops it`.
- Join an invite poll. A join needs a token whose hash is in the poll entry.
  test: `7.a invite poll: each invite link votes once, a reused invite is refused, a link without an invite cannot join`.
- Close or unseal the poll. Those need the admin token, which is derived from a secret the
  organiser never sends.
  test: `3.h the admin token is sent as a bearer header and the admin secret is never sent`.

### 2.6 Outsider without the link

Cannot:

- Find a poll. Ids carry 80 random bits and nothing lists them. The server log holds hashes only.
  test: `6.b find my poll highlights the right head and sends no request containing the poll id`.
- Guess an invite. Tokens carry 128 bits and the server rate limits joins.
  test: `8.a an invite token has 128 bits and 5000 wrong guesses do not join and trip the rate limit`.
- Flood the server with polls or ballots at no cost. See section 9.
  test: `8.a poll creation is rate limited per client`.
- Inject script into the pages or load third-party resources into them. See section 8.
  test: `8.a headers: csp, coop, coep, no referrer on html and api responses`.

### 2.7 Coercer

Someone who pressures a voter to vote a certain way and demands proof.

Can:

- Watch the voter tap. Nothing in the app hides the chosen option on screen.
- Ask the voter for their ballot secret, ballot key and receipt. With those the voter can show
  which log entry is theirs and, after opening, decrypt it with the published seal key to show
  the choice.
- Stand over the voter while they vote from the coercer's own device.

Cannot:

- Be stopped by Sealed. This is the `coercion` limit. If anyone might be pressured to prove their
  vote, do not run that poll here.

## 3. The three key custody modes

| Mode | Who holds `seal_sk` while voting is open | What the server knows |
|---|---|---|
| Sealed results, organiser opens (default) | The organiser's browser only. It is derived from the admin secret and sent with the close request. | Ciphertexts, ballot count, roll. No choice. test: `8.a the server never stores or sees a plaintext choice before unseal in organiser mode` |
| Sealed results, automatic opening at a deadline | The server, in its database (escrow), from the moment of creation. | Everything. It could decrypt every ballot early. It appends `unseal` and `tally` itself at the deadline. test: `7.a deadline poll with automatic opening closes and shows results without the organiser` |
| Live results | Everyone. The `unseal` entry is seq 1 of the log. | Everything, and so does anyone who downloads the log. test: `7.a live poll: the results page updates over events while a second voter votes` |

This is the `server_held_key` limit. The create form says "the server holds the key" when either
non-default mode is chosen.
test: `3.d a closing time with automatic opening sends seal_sk and shows the server holds the key text`.

## 4. Coercion

`coercion`: Sealed has no coercion resistance. A voter can reveal their secret and receipt and
prove how they voted. A voter who is watched while voting has no way to cast a different ballot in
secret. The revote feature does not help: a coercer can demand the last receipt.

## 5. Network metadata

`network_correlation`: the join and the ballot come from the same browser, usually within a minute.
A dishonest server, or anyone between the browser and the server, can match them by address and
timing. What Sealed does about it:

- No per-entry time in the log, only minute-rounded `created`, `closes` and `closed` and the
  hour-rounded checkpoint time.
  test: `8.a the database has no address, user agent or sub minute time column after a full session`.
- No address or user agent in any log line, response or table.
  test: `8.a no response and no log line of a full voting session contains the client address or user agent`.
- The browser downloads the whole roll, never a path for its own leaf.
  test: `8.a there is no per slot path endpoint`.
- The reverse proxy writes no access log (`deploy/Caddyfile`).

What a voter can do: vote from a different network than they joined from, and wait between the two
steps.

`public_order`: the order of ballots in the log is public. If you know when someone voted, the
order can narrow down which ballot is theirs. Sealed does not shuffle entries. The log must be
append-only for receipts to mean anything, so this is a trade.

## 6. The split view problem

`split_view`: the server signs every head. Nothing stops it from signing two different logs for the
same poll and showing one to each person. A single person checking their own receipt against the
log they are shown sees nothing wrong.

Receipts and signed heads help only if compared. Two people who compare their receipts hold two
checkpoints signed by the same key; if neither head is a prefix of the other's log, the server has
been caught. `checkConsistency` in `packages/protocol/src/log/index.ts` does that comparison. The
`/log` page shows recent heads so people have something to compare.
test: `6.b the server key shown equals the well known key`,
test: `6.b a checkpoint signed by another key is flagged`.

There is no outside witness in stage 1. See section 10.

## 7. Link polls are per browser

`per_browser`: a link poll gives one vote per browser, not per person. The browser makes a secret,
joins the roll and votes. A second browser, a private window, or clearing site data gives another
vote, subject to the roll size and the per-poll join rate limit. A link poll suits a group that
trusts each other not to do that. For one vote per person use an invite poll, where each invite
token joins once.
test: `7.a the same browser clearing its vault and voting again is refused only by the roll rules, and a replayed ballot request is refused with duplicate_nullifier`,
test: `4.c a return visit shows the cast state and sends no join and no ballot`.

## 8. Browser storage, XSS and the CSP

`browser_storage`: the voter's secret, ballot key, receipt and the organiser's admin secret live in
`localStorage` of the browser that was used (`apps/web/src/lib/vault.ts`). Clearing site data loses
them. The voter can then no longer change their vote or prove that a receipt is theirs. The app
tells voters to save the receipt elsewhere.

A script injected into the page could read the vault. The defence is to keep scripts out:

- `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'` with no
  inline script, no `eval`, no third-party origin, `object-src 'none'`, `base-uri 'none'`,
  `frame-ancestors 'none'`.
- `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`,
  `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, a `Permissions-Policy` that denies camera, microphone,
  geolocation, payment and usb.
- Fonts, the prover and the proving reference string are served from this origin. The app makes
  no request to any other origin.
  test: `8.a headers: csp, coop, coep, no referrer on html and api responses`,
  test: `3.c a credential is proved and verified in the browser with zero third party requests`,
  test: `5.f recount makes zero third party requests`,
  test: `1.a a request to a third-party origin fails the test`.

Admin secrets and invite tokens travel in the URL fragment, which browsers do not send to the
server, and the app strips them from the address bar on arrival.
test: `3.h the voter link is selected and copyable on arrival and the fragment is stripped from the url`,
test: `4.c invite token in the fragment is used for join and stripped from the url`.

## 9. Denial of service limits

In-memory sliding-window limits keyed by `HMAC(k, address)` with `k` random per process. Defaults
(`packages/server/src/middleware/limits.ts`): 10 poll creations, 60 joins (10 per poll), 60
ballots and 120 admin requests per client per hour; 600 API reads per client per minute. Request
bodies over 64 KB are refused before parsing. Proof verification is bounded to
`SEALED_VERIFY_CONCURRENCY` at once with a queue of `SEALED_VERIFY_QUEUE_MAX`; beyond that the
answer is `503 verifier_unavailable`. At most 2,000 event streams are open at once.

A ballot costs the server about one second of CPU to verify. An attacker with many addresses can
still make the server slow. The limits are a brake against one address, not protection against a
distributed flood; that belongs to the proxy or tunnel in front.
test: `8.a oversized bodies, deep json and wrong content types are refused cheaply`,
test: `8.a verification of 20 concurrent ballots does not block reads on other polls`.

## 10. What stage 2 would add (not built)

None of the following exists in this repository. They are listed so nobody assumes they do.

- An outside witness for signed heads: a second party that records every head the server signs,
  so a split view is caught without two voters comparing notes.
- Per-voter credentials by email or another channel, so an invite poll can say who was invited
  without the organiser handing out links by hand.
- Coercion mitigations: no plan is fixed. Any version needs a way for a voter to lie about their
  vote, which the current receipt design does not allow.

## 11. Legacy review findings and their status

The old voterchain was reviewed in `legacy/REVIEW.md`. Every finding and its status here:

| Finding | Status | Mechanism or reason, and test |
|---|---|---|
| 1. The live service accepts any proof (`which bb` missing under systemd, stub returns true) | Fixed | All-TypeScript verifier, self-test at start, exit before listen. test: `8.a a server whose circuit artifact is corrupt exits non zero and never accepts a connection`, test: `8.a with PATH empty and HOME unset the server still starts with a ready verifier or refuses to start, and never starts unverified` |
| 1. Garbage proofs produce votes | Fixed | test: `8.a a garbage proof is refused over http and the log does not grow`, test: `8.a 200 random and mutated ballots never produce a 201` |
| 1. A switch could disable checks | Fixed | test: `8.a there is no environment variable that turns verification off`, test: `8.a source audit: no stub verifier, no always true branch` |
| 2. One server orders, stores and can rewrite the chain | Mitigated | Signed heads, receipts, public bundle. Residual: split view without an outside witness (section 6). test: `8.a a rewritten entry is detected by verifyChain and by the recount` |
| 2. Operator controls the roll, no endpoint publishes it | Mitigated | The roll is public and every join is logged. Residual: a padded link roll is visible but not provable (section 2.3). test: `8.a the roll is public and the bundle root history matches it` |
| 2. `/chain` omits proofs, nobody can re-verify | Fixed | test: `8.a every accepted ballot is downloadable with its proof and re-verifies outside the server` |
| 2. Operator can drop ballots, no receipt | Fixed | test: `8.a a voter holds a signed receipt and a dropped ballot is detected by checkReceipt` |
| 3. The choice is public and sent to the server | Fixed | Encrypted ballots. test: `8.a the server never stores or sees a plaintext choice before unseal in organiser mode` |
| 3. `/path/<leaf index>` ties a request to a slot | Fixed | Whole-roll download. test: `8.a there is no per slot path endpoint` |
| 3. Server sees IP and time | Mitigated | No addresses or sub-minute times stored or logged. Residual: `network_correlation` at the socket (section 5). test: `8.a no response and no log line of a full voting session contains the client address or user agent`, test: `8.a the database has no address, user agent or sub minute time column after a full session` |
| 3. Live tally exposes early voters | Fixed | Sealed by default. test: `8.a results expose no tally and no per option data while sealed` |
| 3. No coercion resistance | Accepted | Out of scope for stage 1, stated on `/honest` (section 4) |
| 3. Secret in `localStorage`, lost on clear, lost to XSS | Accepted | Stated on `/honest`; CSP and no third-party script reduce XSS (section 8). test: `8.a headers: csp, coop, coep, no referrer on html and api responses` |
| Registration gate: 17-bit passphrase | Fixed | 128-bit invite tokens. test: `8.a an invite token has 128 bits and 5000 wrong guesses do not join and trip the rate limit` |
| No rate limiting, one holder fills every slot | Fixed | test: `8.a one client cannot fill a link poll: the per poll join limit stops it` |
| Anyone can create elections, no quota | Mitigated | Per-client creation limit. Residual: anyone can still create a poll; that is the product. test: `8.a poll creation is rate limited per client` |
| Service is one restart from dead (deleted binary, no toolchain) | Fixed | Pinned flake and lockfile, `deploy/sealed.service`, restart test. test: `8.a the server survives SIGKILL at a random moment during 30 appends and restarts consistent` |
| No version control | Fixed | This repository |
| Global lock around verification | Fixed | test: `8.a verification of 20 concurrent ballots does not block reads on other polls` |
| Memory mutated before the db write | Fixed | test: `8.a a failed database write leaves memory and disk in agreement` |
| Tally lags behind pending votes | Fixed | No blocks; one entry per ballot. test: `8.a ballot count and results never disagree at any point of a session` |
| Thin tests | Fixed | The security suite and every colocated test. test: `8.a the tally equals a recount for 30 random small polls` |
| Stale strings (SHA-256 placeholder note, UltraPlonk comments) | Fixed | Rebuilt from scratch; no `/path` route exists |
| Election id above the field modulus | Fixed | `toField` zeroes the first byte by construction. test: `8.a every poll scope is below the field modulus for 10000 random poll ids` |
| `choice_index` public but unconstrained | Fixed | Replaced by a constrained `signal`. test: `8.a a proof for one signal does not verify for another` |
| Proof format mismatch between browser bb.js and native bb | Fixed | One library in browser, server and CLI. test: `8.a proofs made by the browser build of bb.js verify in the node build` |

## 12. Limit ids

The `/honest` page renders these limits from `apps/web/src/routes/honest/limits.ts`. Each is
discussed above.

| id | section |
|---|---|
| `coercion` | 4 |
| `per_browser` | 7 |
| `network_correlation` | 5 |
| `split_view` | 6 |
| `organiser_controls_roll` | 2.2 |
| `server_held_key` | 3 |
| `browser_storage` | 8 |
| `public_order` | 5 |
