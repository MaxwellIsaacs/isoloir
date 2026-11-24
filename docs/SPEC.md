# Sealed: specification

Sealed is the rebuilt voter-chain. It is the easiest way to run a poll: type a question, share a
link, people vote with one tap on a phone. The cryptography is a bonus the voter never has to think
about. This document is the single source of truth for the build. A copy lives in the project at
`docs/SPEC.md`.

Project directory: `/home/max/sealed` (greenfield, git, branch `master`).
Old project, read-only reference: `/home/max/voterchain` (never edit it, never touch its services).
A read-only copy of the useful parts is in the project under `legacy/`.

## 0. What Sealed is, said honestly

Sealed is a **trust-the-organiser anonymous poll with a tamper-evident log**. It is not a
blockchain and the copy never says it is.

- The server orders and stores everything. One operator runs it.
- Each ballot carries a zero-knowledge proof that it came from someone on the poll's roll, once,
  without saying who.
- Ballots are encrypted until the poll closes, so nobody sees a running tally (in the default mode
  not even the server).
- Everything that happens to a poll is appended to a hash-chained log. The server signs the head of
  the log. Anyone can download the whole log with every proof and recount the poll offline.
- A voter gets a signed receipt and can later check that their ballot is in the published log.

What it does not do, and the product says so in plain words on `/honest`:

- No coercion resistance. A voter can show someone how they voted.
- A "link" poll is one vote per browser, not one vote per person.
- The server could correlate the request that joined the roll with the request that cast a ballot
  by network address and timing. Sealed does not store addresses, but it cannot prove that.
- A dishonest server could show different logs to different people. Receipts and signed heads make
  that detectable only if people compare them. There is no outside witness in stage 1.
- The organiser controls who gets a link.

## 1. Product

### 1.1 Principles

1. **Ten seconds to a poll.** No account, no email, no wallet. Question, two options, Create.
2. **One tap to vote.** Opening the link is enough preparation. The tap is instant.
3. **Security is ambient.** No passphrases, no key ceremonies, no jargon on the main path. The
   words "zero-knowledge" and "Merkle" appear only on the explainer pages.
4. **Honest.** Every claim on the site is one the code delivers and a test checks.
5. **It looks like it belongs on maxisaacs.com.** See section 2.
6. **Accessible.** WCAG 2.2 AA. Keyboard, screen reader, reduced motion, 44 px targets.

### 1.2 Routes (single web app, served by the Sealed server)

| Route | What |
|---|---|
| `/` | Home. One sentence, the create form inline (question + two options visible), a short "how it stays honest" strip, links to `/how` and `/honest`. |
| `/new` | The create form on its own page (same component as home). |
| `/p/:id` | The ballot. Vote here. After voting it shows the receipt state and, when results are available, links to them. |
| `/p/:id/results` | Results page. Sealed state before unsealing, results after. |
| `/p/:id/manage#k=<admin_secret>` | Organiser page: share link, QR, invites, turnout, close and unseal. |
| `/p/:id/verify` | Check my receipt, and "Recount in this browser". |
| `/how` | Interactive walkthrough of how a ballot is sealed, proved, logged, counted. |
| `/honest` | What Sealed does and does not protect. The limits list from section 0, in full. |
| `/log` | The transparency log: server key, recent signed heads, paste-a-receipt checker. |
| `/styleguide` | Design system page (dev aid, linked from nowhere). |
| `/dev/prover` | Prover harness page (dev aid, linked from nowhere). |

### 1.3 Creating a poll (target: under 10 seconds)

- Fields visible by default: question, option 1, option 2, "Add option". Enter in the last option
  adds a new one. Pasting several lines into an option field splits them into options.
- Primary button: "Create poll". It is enabled as soon as there is a question and two options.
- "More options" disclosure (closed by default):
  - Question type: one choice (default), several choices (with optional max picks), ranked.
  - "Add another question" (up to 10 questions in one poll).
  - Who can vote: "Anyone with the link" (default) or "Only people I invite" (a number of single
    use invite links, optional labels that never leave the organiser's browser).
  - Results: "Sealed until the poll closes" (default) or "Live while people vote".
  - Closing: "When I close it" (default) or a date and time. With a date and time there is a
    checkbox "Open the results automatically" (on by default). The helper text says the server
    holds the key in that case.
  - "Let people change their vote" (off by default).
- On create: the app generates the admin secret in the browser, creates the poll, stores the
  admin secret in the browser vault, and lands on the manage page with the share link selected,
  a Copy button, the native share sheet where available (`navigator.share`), and a QR code.
- Acceptance: a headless Chromium test creates a default poll in under 10 seconds of wall clock
  from first keystroke to share link visible, with no more than 4 interactions after typing.

### 1.4 Voting (target: one tap)

- Opening `/p/:id` does, with no user action: load the poll, create the voter secret, join the
  roll, download the roll, and prepare the anonymous credential (the proof) in a web worker.
- The page shows the question and large option buttons at once. They are tappable immediately.
- Single choice: tapping an option casts the ballot. If the credential is still being prepared
  the choice is held and the button shows "Sealing your ballot" with a determinate-looking
  progress line, then it is sent. No second confirmation tap. An "Undo" affordance is shown for
  4 seconds before the ballot is sent (the timer is skipped under `?instant=1` for tests).
- Several choices and ranked: select or order, then one "Cast ballot" button.
- After casting: a calm confirmation ("Your ballot is sealed and in the log"), the receipt saved
  in the browser vault, "Check my receipt" link, and what happens next ("Results open when the
  organiser closes the poll").
- Returning later on the same browser shows the voted state, never the form again (unless
  "change their vote" is on, then it offers "Change my vote").
- Failure states each have their own plain message and a way forward: poll not found, poll
  closed, roll full, invite already used, invite missing, offline, proof failed, rate limited.

### 1.5 Results

- Sealed state: big count of sealed ballots, the closing rule, and nothing else about choices.
- Unsealed: for each question the winner stated in a sentence, horizontal bars with counts and
  percentages (bars are HTML and CSS, also exposed as a real `<table>` for screen readers),
  turnout (ballots out of roll size), ranked questions show rounds as a stepper.
- A "Verified" block: signed by the server key (key id), log length, head hash (shortened),
  "Recount in this browser" button, "Download everything" (the bundle).
- Shareable. The HTML for `/p/:id` and `/p/:id/results` is served with Open Graph tags that carry
  the question, and an Open Graph image rendered by the server.
- Live mode shows the same page updating over Server-Sent Events.

### 1.6 Organiser page

Share link, copy, QR, native share. Turnout ("7 joined, 5 ballots"). In invite mode a table of
invite links with the organiser's private labels and joined or not. Close button. In organiser
unseal mode, closing unseals in the same action. "Download everything". A clear warning that this
page's link is the key to the poll and cannot be recovered, with "Copy organiser link" and
"Download organiser file" (a small JSON file).

## 2. Design: blend with maxisaacs.com

Source of truth for the look: `/home/max/personal_webstite` (Astro source of maxisaacs.com). The
values below were read from `src/styles/tailwind.css`, `src/styles/typography.css`,
`src/styles/main.css`, `src/layouts/Layout.astro`. A copy of the token file and the wallpaper
image is in the project under `design/`. Binding house rules are in `design/design-rules.org`.

### 2.1 Tokens (use these exact values)

```
--color-paper:  #e7e3f5   light purple paper, page background
--color-ink:    #15131c   text
--color-grey:   #6f6a82   secondary text, labels
--color-line:   #15131c1a hairlines (ink at 10%)
--color-accent: #6a57e6   purple, the only accent: links on hover, focus ring, selection, bars
--color-white:  #ffffff
--ease: cubic-bezier(0.22, 0.9, 0.3, 1)
--transition-duration-fast: .2s   --transition-duration: .4s
breakpoints: 500, 700, 1000, 1200, 1400 px
```

Fonts, self-hosted from npm `@fontsource` packages (no request to Google or any third party):

- Serif, for the big statements (poll question, results sentence, home line): **Newsreader**
  variable, weight 400, tight leading 0.92 to 1.05, letter-spacing -0.02em.
- Display, for headings: **Hanken Grotesk** variable, weight 600, letter-spacing -0.01 to -0.03em.
- Sans, body: **Source Sans 3** (the site uses Source Sans Pro), 16 to 19 px fluid, line-height 1.5.
- Mono labels: `ui-monospace, 'SFMono-Regular', Menlo, monospace`, 12 to 13 px, uppercase,
  letter-spacing 0.08em. Used for status, counts, key ids, metadata.

Type scale (fluid clamp between 340 px and 1400 px viewports): display 64 to 168 px, heading-lg
40 to 72, heading 22 to 30, body 16 to 19, body-sm 14 to 16, label 12 to 13.

Texture: the site lays `painting-wallpaper.jpeg` fixed behind everything at opacity 0.16. Sealed
does the same (`design/painting-wallpaper.jpeg`).

Shape: 1 px ink borders, radius 3 to 5 px, no drop shadows except the one modal shadow the site
uses, no gradients, no glass, no glow. Buttons are bordered pills in mono uppercase that invert
(ink background, paper text) on hover, exactly like `.readme_foot a`. Primary action is solid ink
with paper text. Focus ring: 2 px accent outline, 3 px offset.

Header: sticky, transparent, the wordmark `Sealed` on the left in the same style as the site's
`Max Isaacs®` mark, nav on the right as lowercase words separated by commas (the site's pattern).
Footer: a mono label line "A project by Max Isaacs" linking to https://maxisaacs.com, and the
server key id.

Dark mode: `prefers-color-scheme: dark` swaps paper and ink (`--color-paper: #15131c`,
`--color-ink: #e7e3f5`, accent `#8f80f0`, grey `#a39eb8`). Contrast AA in both.

### 2.2 Voice and the binding house rules

- No vertical bar characters as separators in UI copy. No em or en dashes joining clauses in UI
  copy. Two sentences or a comma instead.
- No emoji. No "seamless", "powerful", "elevate", "unleash", "revolutionary", "military-grade",
  "unhackable", "trustless". Never "blockchain" except in the sentence that says Sealed is not one.
- Plain, dense, editorial. Short sentences. Say what happens.
- No gratuitous animation. Motion only on state change, under 400 ms, off under
  `prefers-reduced-motion`.
- These rules are enforced by `scripts/lint-copy.mjs` (part of the lint gate).

## 3. Toolchain (verified on the build box before this spec was written)

- NixOS box, 4 cores, 7.5 GB RAM, no cargo, no nargo. `nix` 2.28 with flakes works unprivileged.
- `flake.nix` pins nixpkgs `d5cc6833999746cffdfe0598f7bc801a57b887a9`: Node 22.23.5, npm 10.9,
  Playwright browsers 1.64.1 (Chromium 1248) already in the store. `node:sqlite` works.
- **All TypeScript.** The old Rust host is not rebuilt. Reason: the same proving library can then
  run in the browser, the server and the recount tool, which removes the proof-format mismatch the
  review flagged, and the whole build is pinned by one flake and one lockfile.
- Circuit: Noir, compiled by `@noir-lang/noir_wasm@1.0.0` in Node (no nargo needed). Proving and
  verifying: `@aztec/bb.js@5.3.0` (UltraHonk). Witness: `@noir-lang/noir_js@1.0.0`.
  Spike result on this box (see `docs/toolchain-spike.md`): compile is deterministic, Pedersen from
  bb.js equals Noir's `pedersen_hash`, proof is 14,656 bytes with 4 public inputs, proving takes
  about 4.5 s in Node with 2 threads, verifying about 1 s, a proof with a changed `signal` is
  rejected.
- Pinned npm set (exact versions, installed once by task 1.a, nobody adds dependencies later):
  `@noir-lang/noir_wasm@1.0.0`, `@noir-lang/noir_js@1.0.0`, `@aztec/bb.js@5.3.0`,
  `@noble/curves`, `@noble/hashes`, `@noble/ciphers`, `hono`, `@hono/node-server`, `zod`,
  `preact`, `preact-iso`, `@preact/signals`, `vite`, `@preact/preset-vite`, `typescript`,
  `vitest`, `@playwright/test@1.64.1`, `@axe-core/playwright`, `eslint`, `typescript-eslint`,
  `qrcode-generator`, `@resvg/resvg-wasm`, `@fontsource-variable/newsreader`,
  `@fontsource-variable/hanken-grotesk`, `@fontsource-variable/source-sans-3`, `tsx`.
- Database: `node:sqlite` (built in, no native addon).
- No human steps anywhere. Every UI check is a Playwright test in headless Chromium.

## 4. Repository layout and ownership

```
flake.nix flake.lock          toolchain (seed; locked, nobody edits)
nightrunner.toml              gate config (seed; LOCKED, nobody edits)
gates/run.sh                  gate driver (seed; locked by nightrunner.toml)
gates/<task>.gate.sh          one acceptance gate per task, written by that task
package.json package-lock.json tsconfig.base.json eslint.config.js vitest.workspace.ts
playwright.config.ts          (1.a)
circuits/sealed_ballot/       Nargo.toml, src/main.nr (seed)
packages/protocol/            @sealed/protocol: pure TS, no Node-only or DOM-only APIs
packages/zk/                  @sealed/zk: circuit artifact, pedersen, tree, prove, verify
packages/server/              @sealed/server: Hono app, node:sqlite store, ledger, routes
packages/recount/             @sealed/recount: the offline recount CLI
apps/web/                     Vite + Preact app (all routes of 1.2)
e2e/                          Playwright specs, one or more files per task: e2e/<task>-*.spec.ts
scripts/                      build, compile, lint-copy, budgets
deploy/                       systemd user unit, Caddyfile, smoke script (8.c)
docs/                         SPEC.md (seed copy of this file), PROTOCOL.md, THREAT_MODEL.md
design/ legacy/               read-only reference (seed)
```

Rules that keep parallel tasks from colliding (gosplan merges every task branch):

- **Never create a top-level `tests/` directory, any `testdata/` directory, or `*_test.go`.**
  gosplan protects those globs. Unit tests are colocated `*.test.ts`. Browser tests go in `e2e/`.
- **Never edit** `nightrunner.toml`, `gates/run.sh`, `CLAUDE.md`, `.claude/**`, `.mcp.json`,
  `.gitattributes`, `legacy/**`, `design/**`, `docs/SPEC.md`.
- **Never create `DONE.md`, `TESTS.md`, handoff files** or anything outside the task's scope.
- **Only 1.a writes `package.json` files and `package-lock.json`.** Later tasks must not add
  dependencies. If something is missing, use what is installed or write it. The two tasks that
  run alone with a wide scope (7.a, 10.a) may edit `package.json` scripts, and may change a
  dependency only when a defect cannot be fixed any other way, with the reason in the commit.
- Aggregators are written once by 1.a and plugged into by file, never edited:
  `apps/web/src/app.tsx` lazy-loads `apps/web/src/routes/<name>/index.tsx`;
  `packages/server/src/app.ts` calls `register(app, ctx)` from `packages/server/src/routes/<name>.ts`.
- Each task writes exactly one gate script `gates/<task>.gate.sh` (for example
  `gates/3.c.gate.sh`). `gates/run.sh` runs every gate script present in the tree, after the
  normal suites. A gate script is plain bash, `set -euo pipefail`, runs from the repo root, uses
  only tools from the dev shell, takes under 10 minutes (10.a: 15), never calls `gates/run.sh`, `npm test` or `npm run e2e`, and
  exits non-zero on any failure.
  A later task may fix an earlier gate only when the gate is wrong, never to weaken it, and must
  say so in the commit message.

## 5. Gates

`nightrunner.toml` (seed) defines three commands, run by gosplan in a clean export of the task
branch with a fresh HOME and no `node_modules`:

- `test`: `bash gates/run.sh test` → `npm ci` if needed, `npm test` (vitest, all workspaces),
  `npm run e2e` (build then Playwright, headless Chromium), then every `gates/*.gate.sh`.
- `lint`: `bash gates/run.sh lint` → `npm run lint` (tsc, eslint, `scripts/lint-copy.mjs`).
- `build`: `bash gates/run.sh build` → `npm run build` (circuit artifact check, tsc build, vite
  build, bundle budgets).

`gates/run.sh` enters the flake dev shell itself, so the gates use the pinned Node and Chromium
whatever the caller's PATH is. It keeps npm's download cache and the proving reference string in
a cache directory outside the export (`$SEALED_CACHE_DIR`, default `/tmp/sealed-gate-cache-<uid>`).

Playwright rules: headless Chromium only, `workers: 1`, every test that needs the server uses the
`sealedServer` fixture from `e2e/fixtures.ts` (1.a), which starts the built server on a free port
with a fresh temporary data directory. Tests never use a fixed port and never call out to the
internet: `e2e/fixtures.ts` aborts every request to a non-loopback host and fails the test if one
was attempted. Keep the number of real in-browser proofs small (each takes several seconds).

## 6. Protocol v1

### 6.1 Encodings

- Field element (BN254 scalar): string `0x` + 64 lowercase hex digits.
- SHA-256 digests: 64 lowercase hex digits.
- Keys, signatures, ciphertexts, proofs: base64url without padding.
- Canonical JSON (`canonical(x)`): UTF-8, object keys sorted by code unit, no whitespace, no
  floats (integers only), arrays in order. Every hash and signature over structured data uses it.
- `H(tag, ...parts)` = SHA-256 over `utf8(tag) || 0x00 || parts concatenated`.
- `toField(digest)` = the digest with its first byte set to 0 (248 bits, always below the BN254
  modulus). This fixes the old "election id above the modulus" bug by construction.

### 6.2 Identifiers and secrets

- `poll_id`: 16 characters of Crockford base32, lowercase, from 80 random bits. The id is the
  capability to see and (in link mode) join the poll.
- `scope = toField(H("sealed/v1/scope", utf8(poll_id)))`.
- `admin_secret`: 32 random bytes, generated in the organiser's browser, kept in the URL fragment
  of the manage link and in the browser vault. Never sent to the server. From it (HKDF-SHA256,
  salt `utf8(poll_id)`): `admin_token = hkdf(info "sealed/v1/admin-token", 32)`,
  `seal_sk = hkdf(info "sealed/v1/seal-key", 32)` (X25519 secret key), `seal_pk` its public key.
  The server stores `admin_hash = sha256(admin_token)`.
- Voter secret: 31 random bytes as a field element, one per poll per browser, in the vault.
  `commitment = pedersen([secret])`, `nullifier = pedersen([secret, scope])` (hash index 0).
- Ballot key: a fresh Ed25519 key pair `(bk_sk, bk_pk)` per poll per browser, in the vault.
  `signal = toField(H("sealed/v1/ballot-key", bk_pk))`.
- Invite token (invite mode): 16 random bytes, in the fragment of the voter's link
  (`/p/<id>#i=<token>`). The server stores `sha256(token)`. 128 bits replaces the old 17-bit
  passphrase.

### 6.3 Circuit `sealed_ballot` (seed: `circuits/sealed_ballot/src/main.nr`)

The old circuit with two changes: `election_id` is renamed `scope`, and the unconstrained public
`choice_index` is replaced by a constrained public `signal`.

```
private: secret: Field, leaf_index: u32, merkle_path: [Field; 16]
public:  voter_root: Field, scope: Field, nullifier: Field, signal: Field
asserts: root(pedersen([secret]), leaf_index, merkle_path) == voter_root
         nullifier == pedersen([secret, scope])
         signal * signal == signal * signal      (binds signal to the proof)
```

Public input order in a proof: `[voter_root, scope, nullifier, signal]`.
Tree: depth 16 (65,536 leaves), empty leaf `0`, node `pedersen([left, right])`, hash index 0.

### 6.4 The credential and the ballot (why the tap is instant)

The proof does not depend on the choice. It authorises a ballot key:

1. On page load the browser joins the roll, downloads the roll, and proves in a worker:
   "I am on this roll, my nullifier is N, and I authorise ballot key `bk_pk`". This is the
   **credential** `{root, nullifier, bk_pk, proof}`. It takes a few seconds, while the voter reads.
2. On tap the browser encrypts the answers to the poll's seal key and signs the ciphertext with
   `bk_sk`. Both are instant.

- Plaintext: `canonical({"v":1,"answers":[...]})`. One answer per question: single = option
  index, several = ascending array of indices, ranked = array of indices in preference order.
  Padded with trailing spaces to the next multiple of 512 bytes so length says nothing.
- Sealed box: ephemeral X25519 key `e`, `shared = x25519(e_sk, seal_pk)`,
  `key = hkdf-sha256(shared, salt = e_pk || seal_pk, info "sealed/v1/box", 32)`,
  XChaCha20-Poly1305 with a random 24-byte nonce. `ct = e_pk || nonce || aead_output`.
- `sig = ed25519_sign(bk_sk, H("sealed/v1/ballot", utf8(poll_id), ct))`.
- Ballot = `{root, nullifier, bk_pk, proof, ct, sig}`.
- Changing a vote (only if the poll allows it): `{nullifier, ct, sig}` signed by the same ballot
  key. No new proof.

### 6.5 The log

Each poll has one append-only log. Entry:

```
{ "seq": n, "type": T, "body": {...}, "prev": <hash of entry n-1, or 64 zeros>, "hash": h }
h = sha256(canonical({seq, type, body, prev}))
```

Types and bodies:

| type | body |
|---|---|
| `poll` | `{v:1, poll_id, def, seal_pk, admin_hash, invites?: [sha256(token)...], created: "YYYY-MM-DDTHH:MMZ", key_id, circuit: {noir, bb, bytecode_sha256, vk_sha256}}` always seq 0 |
| `join` | `{commitment, invite?: sha256(token)}` leaf index = number of earlier joins |
| `ballot` | `{root, nullifier, bk_pk, proof, ct, sig}` |
| `revote` | `{nullifier, ct, sig}` |
| `close` | `{closed: "YYYY-MM-DDTHH:MMZ", reason: "organiser" or "deadline"}` |
| `unseal` | `{seal_sk}` |
| `tally` | `{roll, ballots, counted, spoiled, questions: [...]}` (the result, section 6.7) |

`def` = `{questions: [{kind: "single"|"multi"|"ranked", prompt, options: [..], max_picks?}],
eligibility: "link"|"invite", max_voters, results: "sealed"|"live", unseal: "organiser"|"auto",
closes?: "YYYY-MM-DDTHH:MMZ", revote: bool}`.
Limits: 1 to 10 questions, prompt 1 to 280 characters, 2 to 20 options of 1 to 120 characters,
`max_voters` 2 to 65,536 (default 500 for link polls; the invite count for invite polls, at most
2,000).

Entries carry no per-entry wall-clock time. The only times are the minute-rounded `created`,
`closes`, `closed`, and the hour-rounded checkpoint time.

Live polls: the `unseal` entry is appended right after `poll` (the key is public from the start).
Auto unseal: the server holds `seal_sk` (received at creation) and appends `close`, `unseal`,
`tally` at the deadline or when the organiser closes.
Organiser unseal: the server never has `seal_sk` until the organiser's browser sends it with the
close request (or later with unseal). Until then the server cannot read a single ballot.

**Checkpoint** (signed head), issued on every append:
`{poll_id, size, head, at: "YYYY-MM-DDTHHZ", key_id, sig}` where
`sig = ed25519_sign(server_sk, H("sealed/v1/checkpoint", canonical({poll_id, size, head, at})))`,
`size` = number of entries, `head` = hash of the last entry.
`key_id` = first 16 hex digits of `sha256(server_pk)`. The server key is created on first start in
the data directory (file mode 0600) and published at `/.well-known/sealed-key.json`.

**Receipt**, returned for every join and ballot: `{poll_id, seq, hash, checkpoint}`.

**Server log** (global): a second hash chain with entries `{type: "head", body: {poll:
sha256(poll_id), size, head}}` appended when a poll is created, closed and tallied, with its own
checkpoints under `poll_id = "_server"`. It never contains a poll id or a question.

### 6.6 Server acceptance rules (fail closed)

A ballot is appended only if all hold, in this order: poll exists and is open; body parses and
sizes are sane; `root` is in the poll's root history (the root after any join); `nullifier` not
seen (else `409 duplicate_nullifier`); `sig` verifies under `bk_pk`; the proof verifies with
public inputs `[root, scope, nullifier, toField(H("sealed/v1/ballot-key", bk_pk))]`.

- There is **no code path** that accepts a ballot without a successful proof verification. No
  stub, no "verifier unavailable, accepting", no environment switch, no test mode.
- At start the server loads the committed circuit artifact, checks its hashes against the
  manifest, builds the verifier, and runs a self-test: a committed known-good proof must verify
  and a tampered copy must be rejected. If any of that fails the process exits non-zero before it
  listens. `GET /api/health` reports `verifier: "ready"` only after the self-test.
- If verification throws at request time the answer is `503 verifier_unavailable` and nothing is
  written.
- Proofs are verified outside any database transaction and outside any global lock, at most
  `SEALED_VERIFY_CONCURRENCY` (default 2) at a time, the rest queue (queue limit 200, then 503).
  The append (nullifier uniqueness, log entry, checkpoint) is one SQLite transaction. The
  database is written before any in-memory state changes.

### 6.7 Tally and recount

Counting rule: the ballots that count are `ballot` entries that pass 6.6 checks. Per nullifier the
ciphertext that counts is the one in the `ballot` entry, or the last valid `revote` if the poll
allows revotes. A ciphertext that does not decrypt, does not parse, or has an answer that is out
of range for its question is `spoiled` (counted in `spoiled`, not in any option).

- single: count per option. multi: count per option, at most `max_picks` picks. ranked: instant
  runoff; each round eliminate the option with the fewest votes, ties broken by fewest first-round
  votes then highest option index; stop when one option has more than half of the continuing
  ballots; rounds are reported.
- `tally.questions[i]` = `{kind, counts: [...], winner: [indices], rounds?: [...]}`.

**Bundle** (`GET /api/polls/:id/bundle`): `{format: "sealed-bundle/v1", poll_id, entries: [...],
checkpoint, server_key: {key_id, pk}}`.

**Recount** (`sealed-recount bundle.json`, and the same code in the browser): recompute every
entry hash and the chain; check the checkpoint signature and that it matches the last entry;
check seq 0 is `poll` and the circuit hashes match the recounter's own artifact; rebuild the tree
from `join` entries and the root history; for each `ballot`: root in history at that point,
nullifier unique, signature valid, proof valid; apply revotes; if there is an `unseal` entry check
`x25519_pub(seal_sk) == seal_pk`, decrypt, tally, and compare with the `tally` entry byte for
byte in canonical form. Exit 0 and print a short report if everything holds, exit 1 with the
first failure otherwise.

## 7. HTTP API (JSON under `/api`, errors are `{error: {code, message}}`)

| Method and path | Body / auth | Success |
|---|---|---|
| `POST /api/polls` | `{poll_id, def, seal_pk, admin_hash, seal_sk?, invites?}` (`seal_sk` required when `results: "live"` or `unseal: "auto"`, forbidden otherwise) | `201 {poll_id, checkpoint}` |
| `GET /api/polls/:id` | | `{poll: {poll_id, def, seal_pk, status, roll_size, ballot_count, seal_sk?}, checkpoint}` status is `open`, `closed` or `unsealed` |
| `GET /api/polls/:id/roll` | | `{commitments: [...], root}` the whole roll, never one path |
| `POST /api/polls/:id/join` | `{commitment, invite_token?}` | `201 {index, receipt}` |
| `POST /api/polls/:id/ballots` | ballot | `201 {receipt}` |
| `POST /api/polls/:id/revotes` | `{nullifier, ct, sig}` | `201 {receipt}` |
| `POST /api/polls/:id/close` | `Authorization: Bearer <admin_token>`, `{seal_sk?}` | `{status, checkpoint}` |
| `POST /api/polls/:id/unseal` | admin, `{seal_sk}` | `{status, checkpoint}` |
| `GET /api/polls/:id/admin` | admin | `{invites: [{hash, joined}], roll_size, ballot_count}` |
| `GET /api/polls/:id/results` | | sealed: `{status, ballot_count, roll_size}`. unsealed: plus `{tally, checkpoint}` |
| `GET /api/polls/:id/entries?from=&limit=` | | `{entries, checkpoint}` (limit at most 500) |
| `GET /api/polls/:id/bundle` | | the bundle |
| `GET /api/polls/:id/events` | SSE | events `state` with `{status, roll_size, ballot_count}` |
| `GET /api/log?from=&limit=` | | `{entries, checkpoint}` of the server log |
| `GET /.well-known/sealed-key.json` | | `{key_id, pk, alg: "ed25519"}` |
| `GET /api/health` | | `{ok, verifier, circuit}` |

The client chooses `poll_id` (so the admin keys can be derived before the request); the server
rejects malformed ids and duplicates (`409 poll_exists`).

Error codes: `bad_request` 400, `invalid_proof` 400, `invalid_signature` 400, `unknown_root` 400,
`unauthorized` 401, `not_found` 404, `poll_exists` 409, `duplicate_nullifier` 409,
`duplicate_commitment` 409, `invite_used` 409, `invite_required` 403, `roll_full` 409,
`closed` 410, `not_closed` 409, `too_large` 413, `rate_limited` 429 (with `Retry-After`),
`verifier_unavailable` 503.

Abuse limits (all configurable by environment, defaults here): request body at most 64 KB;
per client per hour: 10 polls created, 60 joins (10 per poll), 60 ballots; 600 reads per minute.
The client key is `HMAC(k, address)` where `k` is random at process start and never stored; the
limiter is in memory only. The address comes from the socket, or from `X-Forwarded-For` only when
`SEALED_TRUST_PROXY=1`.

Privacy rules for the server: no access log with addresses, no address or user agent in the
database, in any log line, or in any response. Response headers on every HTML and API response:
a strict Content-Security-Policy (self only, `wasm-unsafe-eval` for the prover, no inline script,
no third-party origin), `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `Permissions-Policy` denying everything unused.
The web app makes no request to any other origin, including for fonts and for the proving
reference string, which is vendored and served from `/crs/`.

Server configuration (environment): `SEALED_PORT` (default 8830), `SEALED_HOST` (default
`127.0.0.1`), `SEALED_DATA_DIR` (default `./data`), `SEALED_PUBLIC_ORIGIN`, `SEALED_TRUST_PROXY`,
`SEALED_VERIFY_CONCURRENCY`, and the limit overrides `SEALED_LIMIT_*`.

## 8. Stage 1 security scope mapped to tasks

| Approved item | Where |
|---|---|
| Fix the fail-open verifier | 2.b (self-test, no stub), 4.a (no listen before self-test), 5.b (intake), 8.a (regression suite) |
| Rebuild from source, reproducible toolchain | seed flake, 1.a (pinned lockfile), 2.b (artifact manifest and check), 10.a (two-build comparison) |
| Signed published tally, proofs available, anyone can recount | 3.a, 4.b, 5.c, 5.d (CLI), 5.f (in the browser) |
| Weak passphrase and rate limiting | 128-bit invites 5.a, limiter 2.f, tests 8.a |
| Stop leaking choice, timing, slot where feasible | encrypted ballots 2.d, whole-roll download 5.a, no per-entry times 3.a, no addresses 2.f, audit 9.a |
| Hide live tally during voting | sealed by construction 2.d, 5.c |
| Transparency log | 3.a, 4.a, 5.e, 6.b |

## 9. Non-goals for this run

Deploying, DNS, touching the old voterchain service or its Caddy units, accounts, email, payments,
coercion resistance, an outside witness for the log, native apps, translations, scheduling polls.
