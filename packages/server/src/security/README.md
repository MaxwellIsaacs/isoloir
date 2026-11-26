# Security regression suite (task 8.a)

Every finding of `legacy/REVIEW.md` is a test against the integrated system. The server is started
as a child process from source (`spawn.ts`), or composed in process with the real ledger, store and
verifier. Nothing is mocked: proofs are real. The whole suite builds 7 real proofs (budget 20):
`trust-operator` 3, `leaks` 2, `fail-closed` 1, `risks` 1 (the fixture bundles are
checked, not made; the rest of the suite needs none).

Run it with `npx vitest run packages/server/src/security`.

| Review finding | Test title (all start with `8.a`) | File |
|---|---|---|
| Finding 1, fail-open verifier: `which` missing under systemd | a server whose circuit artifact is corrupt exits non zero and never accepts a connection | fail-closed.test.ts |
| Finding 1, fail-open verifier: stub verifier returns true | a server whose self test vector is tampered exits non zero | fail-closed.test.ts |
| Finding 1, fail-open verifier: environment of the service | with PATH empty and HOME unset the server still starts with a ready verifier or refuses to start, and never starts unverified | fail-closed.test.ts |
| Finding 1, fail-open verifier: garbage proofs accepted | a garbage proof is refused over http and the log does not grow | fail-closed.test.ts |
| Finding 1, fail-open verifier: any proof accepted | 200 random and mutated ballots never produce a 201 | fail-closed.test.ts |
| Finding 1, fail-open verifier: a switch that disables checks | there is no environment variable that turns verification off | fail-closed.test.ts |
| Finding 1, fail-open verifier: the stub in source | source audit: no stub verifier, no always true branch | fail-closed.test.ts |
| Finding 2, trust the operator: `/chain` omits proofs | every accepted ballot is downloadable with its proof and re-verifies outside the server | trust-operator.test.ts |
| Finding 2, trust the operator: the roll is private | the roll is public and the bundle root history matches it | trust-operator.test.ts |
| Finding 2, trust the operator: dropped ballots, no receipt | a voter holds a signed receipt and a dropped ballot is detected by checkReceipt | trust-operator.test.ts |
| Finding 2, trust the operator: the operator can rewrite the chain | a rewritten entry is detected by verifyChain and by the recount | trust-operator.test.ts |
| Finding 3, leaks at the edges: the choice is sent in the clear | the server never stores or sees a plaintext choice before unseal in organiser mode | leaks.test.ts |
| Finding 3, leaks at the edges: `/path/<leaf index>` ties a request to a slot | there is no per slot path endpoint | leaks.test.ts |
| Finding 3, leaks at the edges: the server sees address and time | no response and no log line of a full voting session contains the client address or user agent | leaks.test.ts |
| Finding 3, leaks at the edges: the database keeps who and when | the database has no address, user agent or sub minute time column after a full session | leaks.test.ts |
| Finding 3, leaks at the edges: live tally exposes early voters | results expose no tally and no per option data while sealed | leaks.test.ts |
| Finding 3, leaks at the edges: ciphertext length leaks the choice | ciphertext length is identical for every choice of a single question poll | leaks.test.ts |
| Weak passphrase: 17 bits, three words from fifty | an invite token has 128 bits and 5000 wrong guesses do not join and trip the rate limit | abuse.test.ts |
| No rate limiting: one holder fills every slot | one client cannot fill a link poll: the per poll join limit stops it | abuse.test.ts |
| No rate limiting, anyone can create elections | poll creation is rate limited per client | abuse.test.ts |
| Global lock around verification | verification of 20 concurrent ballots does not block reads on other polls | abuse.test.ts |
| Memory before db write | a failed database write leaves memory and disk in agreement | integrity.test.ts |
| Tally lag: only sealed blocks counted | ballot count and results never disagree at any point of a session | integrity.test.ts |
| Thin tests: nothing for the verifier, routes or Merkle path | the tally equals a recount for 30 random small polls (and every other test in this directory) | integrity.test.ts |
| Service is one restart from dead, persistence | the server survives SIGKILL at a random moment during 30 appends and restarts consistent | integrity.test.ts |
| Election id vs modulus: 81% of 32-byte ids exceed the field modulus | every poll scope is below the field modulus for 10000 random poll ids | risks.test.ts |
| Unconstrained choice index | a proof for one signal does not verify for another | risks.test.ts |
| Proof format: browser bb.js against native `bb` | proofs made by the browser build of bb.js verify in the node build | risks.test.ts |
| Headers and the web app's isolation (spec section 7) | headers: csp, coop, coep, no referrer on html and api responses | abuse.test.ts |
| Hostile bodies | oversized bodies, deep json and wrong content types are refused cheaply | abuse.test.ts |

## Not covered here, and where it is covered

- Proof format, browser side: this directory has no browser. The fixture bundles under
  `fixtures/bundles` were made by the node build and are verified here. The browser build is covered
  by `e2e/7.a-golden.phone.spec.ts`, title "7.a golden path on a phone: create in under 10 seconds,
  share link, three people vote with one tap each, organiser closes, results are right, recount
  matches": its step "the bundle downloaded through the page passes the built sealed-recount"
  verifies, with the node build, the proofs a browser made. `7.a` did not save a browser-made bundle
  under `fixtures/`.
- Stale strings, no version control, deleted binary: removed by the rebuild (git, one flake, one
  lockfile; `10.a` compares two builds). No `/path` route exists to carry a stale note.
- No coercion resistance and `localStorage` secrets: stated as non-goals in spec section 9 and on the
  honest page (task 3.f).

## Helpers

- `spawn.ts`: `spawnServer({env, dataDir, inheritEnv, launch})` returns `{origin, kill, stderr}`;
  `spawnUntilExit` is for servers that must refuse to start; `http` is a one line client.
- `client.ts`: an honest organiser and voter over http (derive keys, join, download the roll, prove,
  seal, sign), plus `forgedBallot` (valid signature, arbitrary proof).
- `audit.ts`: the text scan behind the source audit.
