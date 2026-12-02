# Isoloir

**Anonymous polls you can check.** Type a question, share a link, people vote with one tap. No accounts, no wallet, no email.

An *isoloir* is the curtained voting booth France made mandatory in 1913: nobody sees your choice, everyone can check the count. (The app was called Sealed until December 2026. Old sealed.maxisaacs.com links still work.)

**Live demo: [isoloir.maxisaacs.com](https://isoloir.maxisaacs.com)**

<p align="center">
  <img src="docs/shots/home.desktop.png" width="62%" alt="Create a poll">
  <img src="docs/shots/vote-ready.phone.png" width="22%" alt="Voting on a phone">
</p>

Every ballot carries a zero-knowledge proof that it came from someone on the poll's roll, exactly once, without saying who. Ballots stay encrypted until the poll closes, so nobody sees a running tally, not even the server in the default mode. Everything that happens to a poll goes into a hash-chained log that the server signs. Anyone can download the whole log with every proof and recount the poll themselves, in the browser or with an offline CLI.

<p align="center">
  <img src="docs/shots/results-ranked.desktop.png" width="49%" alt="Ranked-choice results with the signed result">
  <img src="docs/shots/verify-passed.desktop.png" width="41%" alt="Recounting a poll in the browser">
</p>

## How it works

- **Membership proof.** Joining a poll adds a Pedersen commitment to a depth-16 Merkle tree (the roll). A ballot proves, in a 35-line [Noir circuit](circuits/sealed_ballot/src/main.nr), knowledge of a secret whose commitment is in the tree, plus a nullifier bound to the poll so a second vote is rejected. Semaphore-style, proved with UltraHonk via `@aztec/bb.js` right in the voter's browser.
- **Sealed ballots.** The choice is encrypted to the poll's X25519 seal key (ephemeral X25519 + XChaCha20-Poly1305). The organiser's browser holds the seal key and releases it at close.
- **Tamper-evident log.** Polls, joins, ballots and the close are appended to a hash chain. The server signs the head with an Ed25519 key published at `/.well-known/sealed-key.json`. Voters get a signed receipt and can later confirm their ballot is in the log.
- **Recount anywhere.** `/p/<id>/verify` reruns every check client side: chain, signatures, proofs, nullifiers, decryption, tally. The same code ships as a CLI (below).
- **Poll types.** One choice, several choices (with an optional cap), and ranked choice (instant runoff). Link polls (one vote per browser) or invite polls (one vote per invite).

Wire format: [docs/PROTOCOL.md](docs/PROTOCOL.md).

## What it does not protect against

Isoloir is a trust-the-organiser poll with a tamper-evident log. It is not a blockchain. In plain words, also on the [/honest](https://isoloir.maxisaacs.com/honest) page:

- No coercion resistance. A voter can show someone how they voted.
- A link poll is one vote per browser, not one vote per person. Use invites when that matters.
- The server could correlate the join request and the ballot request by network address and timing. It does not store addresses, but it cannot prove that.
- A dishonest server could show different logs to different people. Signed heads and receipts make that detectable only if people compare them. There is no outside witness yet.

Full analysis with a test per claim: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Stack

TypeScript end to end: Noir + `@aztec/bb.js` for proofs, Hono and `node:sqlite` on the server, Preact + Vite in the browser, Playwright for e2e. One proving library is shared by the browser, the server and the recount tool. Fonts are self-hosted and no page talks to another origin.

## Quick start (about 60 seconds after the first `npm ci`)

```
nix develop                 # pinned Node 22, npm, Playwright Chromium
npm ci                      # once
npm run build               # circuit check, TypeScript builds, Vite build, bundle budgets
node packages/server/dist/main.js
```

Then open <http://127.0.0.1:8830/>. The first start creates `./data/server-key.json` and downloads
the proving reference string; the line `sealed listening on http://127.0.0.1:8830` means the
verifier passed its self-test. Type a question and two options, create the poll, open the share
link in another browser, tap an option.

For development, `npm run dev` starts the server under `tsx watch` and the Vite dev server with an
`/api` proxy.

## Gates

The verifier for this repository runs three stages. Each must exit 0.

```
bash gates/run.sh lint      # tsc, eslint, copy lint, skip lint
bash gates/run.sh build     # npm run build
bash gates/run.sh test      # vitest, Playwright e2e, then every gates/*.gate.sh
```

`gates/run.sh` enters the flake dev shell itself. One `gates/<task>.gate.sh` exists per task of the
build; each is a plain bash check that runs from the repo root. The test stage takes 20 to 40
minutes on a 4-core box.

## The demo and the recount tool

`npm run demo` (after `npm run build`) starts a server on a temporary data directory, creates a
poll, joins three voters, proves and casts three ballots, closes the poll, downloads the bundle and
recounts it. It exits 0 only if the recount matches the signed tally.

The recount tool checks a bundle without trusting the server:

```
node packages/recount/dist/cli.js fixtures/bundles/single-5.json
node packages/recount/dist/cli.js https://isoloir.maxisaacs.com/p/<poll id>
node packages/recount/dist/cli.js --version      # the circuit hashes this tool accepts
```

It prints one line per step (format, chain, checkpoint, structure, circuit, roll, signatures,
proofs, nullifiers, seal key, decrypt, tally) and the result. Exit 0 means every check passed, 1
means a check failed, 2 means bad input, 3 means the tool itself failed its self-test. The same
code runs in the browser at `/p/<id>/verify`. Fixture bundles that must fail, and where, are in
`fixtures/bundles/` with their expected results in `fixtures/bundles/manifest.json`.

## Repository layout

| Path | What |
|---|---|
| `flake.nix`, `flake.lock` | Toolchain pin. |
| `nightrunner.toml`, `gates/run.sh` | Gate configuration and driver. |
| `gates/<task>.gate.sh` | One acceptance gate per build task. |
| `package.json`, `package-lock.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `playwright.config.ts` | Workspace configuration. |
| `circuits/sealed_ballot/` | The Noir circuit, 35 lines. |
| `packages/protocol/` | `@sealed/protocol`: encodings, schemas, log, crypto, tally, bundle verifier. Pure TypeScript, runs in Node and browsers. |
| `packages/zk/` | `@sealed/zk`: circuit artifact and manifest, Pedersen, Merkle tree, prove, verify, self-test vector. |
| `packages/server/` | `@sealed/server`: Hono app, `node:sqlite` store, ledger, routes, verifier queue, security regression suite. |
| `packages/recount/` | `@sealed/recount`: the offline recount CLI. |
| `apps/web/` | Vite and Preact app: home, create, vote, results, manage, verify, how, honest, log. |
| `e2e/` | Playwright specs, headless Chromium, one or more files per task. |
| `scripts/` | Build, circuit compile, copy lint, budgets, fixtures, demo. |
| `deploy/` | systemd user unit, Caddyfile, build, smoke and backup scripts, install README. |
| `fixtures/bundles/` | Good and deliberately broken bundles for the recount. |
| `docs/` | The specification and the documents listed below. |
| `design/`, `legacy/` | Read-only reference: design tokens and the review of the old voterchain. |

## Design

The look is that of [maxisaacs.com](https://maxisaacs.com): the paper and ink colours, the one
purple accent, Newsreader for the big statements, Hanken Grotesk for headings, Source Sans 3 for
body text, mono uppercase labels, 1 px borders, no shadows or gradients, the painting wallpaper at
low opacity. The exact tokens are in `design/` and in `docs/SPEC.md` section 2, and the binding copy
rules in `design/design-rules.org` are enforced by `scripts/lint-copy.mjs`. Fonts are self-hosted;
no page makes a request to any other origin.

## The old voterchain

This repository replaces `voterchain`, the Rust and React prototype (kept on the [`voterchain`](https://github.com/MaxwellIsaacs/isoloir/tree/voterchain) branch) reviewed in
[legacy/REVIEW.md](legacy/REVIEW.md). That service was found running with its proof verifier
stubbed out (it accepted any proof), with a 17-bit passphrase as its only gate, with the choice sent
in the clear, with a live tally, with no receipts, no published proofs, no source control and a
deleted binary. Isoloir is a rebuild from scratch in TypeScript with one proving library in the
browser, the server and the recount tool. Every finding of that review is mapped to a fix, a
mitigation or an accepted limit, each with a test, in
[docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) section 11. The old service and its units were not
touched by this build; retiring them is described in [deploy/README.md](deploy/README.md).

## Documents

- [docs/SPEC.md](docs/SPEC.md): the specification the build followed.
- [docs/PROTOCOL.md](docs/PROTOCOL.md): the wire protocol as implemented, with a worked example
  from a real bundle and a list of deviations from the spec.
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md): assets, actors, what each can and cannot do, with
  tests; key custody modes; the legacy review mapping.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): configuration, backups, the proxy, logs, upgrades, rate
  limits, and what to do when something fails.
- [docs/toolchain-spike.md](docs/toolchain-spike.md): measured facts about the toolchain.
- [deploy/README.md](deploy/README.md): self-hosting with a systemd user unit and Caddy.
- [packages/server/src/security/README.md](packages/server/src/security/README.md): the security
  regression suite and its mapping to the review.

## License

[AGPL-3.0](LICENSE). If you run a modified Isoloir as a service, you must publish your changes.
