# VoterChain: honest review

Reviewed 2026-11-22 from `/home/max/voterchain` (Rust source, built web bundle, compiled circuit, SQLite db, service logs). Nothing was rebuilt or restarted.

## Headline

**A sound, small anonymous-polling prototype with a correct-looking ZK core, currently running in a state where it verifies nothing.** The design is the standard Semaphore-style construction and the code is clean, but the live service accepts any proof, the "chain" is a single-operator hash log, and there is no source control on this box.

## What it is

- Anonymous polls for a closed group. Voters register a Pedersen commitment to a secret; the roll is frozen into a depth-16 Merkle tree (max 65,536 voters); each ballot carries a zero-knowledge proof of membership plus a nullifier that blocks double voting.
- Three parts: a 68-line Noir circuit, a ~1,500-line Rust server (axum + SQLite + Barretenberg), and a React front end branded "Sealed" that proves in the browser with bb.js.
- Votes are batched into SHA-256 hash-chained blocks, one per 10 votes.

## Real vs aspirational

| Piece | State |
|---|---|
| Noir circuit (membership + nullifier) | Real. Compiled artifact present, Noir 1.0.0-beta.20. Source only survives embedded in the artifact. |
| Server API (create, register, open, vote, results, chain, close) | Real, running on 127.0.0.1:3010 behind Caddy on :8080. |
| Persistence and restart recovery | Real, and the one thing with a test. |
| Browser prover | Built bundle present. Source is not on this box. Not exercised by me. |
| Proof verification on the live box | **Not happening.** See finding 1. |
| "Blockchain" | A hash chain kept by one server. No peers, no consensus, no signatures, no external anchor. |
| "Even the operator can't see through" (the app's own tagline) | True of the proof only. Not true of network metadata. See finding 3. |
| End-to-end use | The db holds 5 test elections, 1 registered commitment, 0 votes. No evidence here that a real vote has ever gone through. |

## Top findings

### 1. The live service accepts any proof (critical, but a one-line cause)

- `find_bb_binary()` in `src/host/src/bb.rs` runs `which bb` and uses `?` on the result. Under systemd the unit's `PATH` has no `which`, so the function returns `None` before it ever checks `~/.bb/bb` (which exists).
- With no `bb`, `verifier.rs` returns `Ok(true)` for every proof and `pedersen.rs` builds the Merkle tree with SHA-256, so the root cannot match the circuit either. The startup log confirms it: "`bb` not found — Merkle tree is using SHA-256".
- Net effect: anyone who can reach :8080 (bound to all interfaces) can cast unlimited votes in any open election with garbage proofs and fresh nullifiers. A real browser proof would be generated against the wrong root.
- Fix: fail closed. Remove the stub, refuse to start without `bb`, take the path from an env var.

### 2. The trust model is "trust the operator", and the name suggests otherwise

- One server orders, stores and can rewrite the whole chain. The hash chain detects accidental corruption, not a dishonest operator.
- The operator controls the voter roll. Commitments can be added before opening (or directly in SQLite); there is no endpoint that publishes the roll.
- `/chain` omits proof bytes, so nobody outside can re-verify a single ballot. Public verifiability is designed for but not delivered.
- The operator can silently drop ballots. Voters get no receipt to contest with.

### 3. Anonymity holds in the math and leaks at the edges

- The choice is public and sent straight to the server, which sees IP and time. A voter fetches `/path/<their leaf index>` just before voting, which ties that request to a registration slot.
- The tally is live while voting is open, so early or solitary voters are exposed by timing.
- No coercion resistance: a voter can prove how they voted by revealing their secret.
- The secret lives in `localStorage`. Clear the browser, lose the vote. XSS, lose it to someone else.

## Other weaknesses

- **Registration gate is weak.** The generated passphrase is 3 words from a 50-word list: 125,000 combinations, about 17 bits. The code comment says "~40 bits". No rate limiting. One passphrase holder can fill every slot with their own commitments.
- **Service is one restart from dead.** The process is running from a deleted binary (`src/target/` is gone), and there is no `cargo` or `nargo` on the box. A reboot will not bring it back.
- **No version control.** `/home/max/voterchain` is not a git repo. No README, no docs, no front-end source, no circuit source. The original appears to live in a Dropbox folder on another machine.
- **Global lock around verification.** Each vote spawns `bb` and recomputes the verification key while holding the one mutex over all elections. A handful of concurrent voters stalls everything.
- **Memory is mutated before the db write.** A failed write leaves memory and disk disagreeing until restart.
- **Tally lags.** `tally()` counts sealed blocks only; `total_votes` counts pending too. Up to 9 votes are invisible in results until the next block or close.
- **Thin tests.** One persistence test. Nothing for the circuit, the verifier, the routes, or the Merkle path.
- **Stale strings.** `/path` still returns a note saying the tree uses SHA-256 as a placeholder. Comments mix UltraPlonk and UltraHonk.
- **Anyone can create elections.** No auth, no quota, no expiry.

## Unverified risks worth a test

- **Election id vs field modulus.** Ids are 32 random bytes. About 81% of those exceed the BN254 scalar modulus. The browser reduces mod r; the server passes raw bytes to the verifier and to the URL. Whether `bb` reduces or rejects is unknown, and the stub has hidden it.
- **`choice_index` is public but never constrained in the circuit.** UltraHonk should still bind it to the proof. Worth one negative test (same proof, different choice, must fail), because if it does not bind, the server can flip votes.
- **Proof format.** The verifier chunks the proof into 32-byte fields and assumes the browser's bb.js version matches the native `bb` 5.0.0 pin. Never observed working here.

## Strengths

- **Right construction, kept small.** Commitment, Merkle membership, election-scoped nullifier. Nothing invented, nothing extra. The whole circuit fits on one screen.
- **Readable, well-commented Rust.** Clear split between a pure `core` crate and the `host`. Comments are candid about placeholders.
- **Sensible persistence.** Write-through with rehydration; nullifiers and the tree are derived, not stored; the `(election_id, nullifier)` primary key enforces one-vote at the storage layer too.
- **Client-side proving.** The secret is designed never to leave the device, and the built front end does carry the prover.
- **Low-friction UX idea.** One shared passphrase, no accounts, no wallet, no token. That is the actual differentiator against on-chain voting tools.
- **A front end with a point of view.** "Sealed" has real design, not a template.

## Strongest honest pitch

> **Anonymous polls for groups that already trust the organiser to run the poll, but should not have to trust them with who said what.** No accounts, no wallets: share a passphrase, vote from a browser, and a zero-knowledge proof shows each ballot came from someone on the roll, once, without saying who.

- Target: team retros, board and committee votes, co-op and union straw polls, class feedback. Not public elections.
- Drop "blockchain" from the pitch. Say "tamper-evident log". Better still, publish the roll and the proofs so anyone can recount; then "verifiable" becomes true.
- The tagline "the operator sees results, not who said what" is fair once finding 1 is fixed and the metadata caveats are stated.

## What to do next, in order

1. Fail closed on missing `bb`; fix `find_bb_binary`; rebuild.
2. Put it in git, with the circuit and front-end source.
3. One end-to-end test: real browser proof, real `bb` verify, plus negative cases (wrong choice, wrong root, replayed nullifier).
4. Publish the roll and full proofs at `/chain` and ship a standalone recount script.
5. Per-voter invite codes or a stronger passphrase with rate limiting.
6. Hide the tally until close.

## Could not verify

- Whether a browser-generated proof verifies against native `bb` (no toolchain, no votes in db, live verifier stubbed).
- Whether the tests pass (no `cargo` on the box).
- Proving time and bundle behaviour in a real browser session.
- Anything about the original repo's history; there is no git log here.

## Related

- Preview site: http://100.104.96.109:8871/ (tailnet only), source in `/home/max/voterchain/site`, service `caddy-voterchain-site`. Its limitations section mirrors the findings above.
- Screenshots: [desktop hero](shots/d-hero.png), [mobile hero](shots/m-hero.png), [desktop demo](shots/d-demo.png), [mobile demo](shots/m-demo.png), [protocol](shots/d-how.png), [circuit](shots/d-circuit.png), [limits](shots/d-limits.png)
