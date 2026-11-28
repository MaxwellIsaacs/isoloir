# Sealed release note

## What was built

1. A web app for anonymous polls: ask a question, share a link, vote with one tap on a phone.
2. Every ballot carries a zero knowledge proof that it came from someone on the poll's roll, once, without saying who.
3. Ballots are sealed in the browser. In the default mode only the organiser can open them, after the poll closes.
4. The server keeps one append only log per poll, chains every entry to the one before and signs the head.
5. Every voter gets a signed receipt that they can check against the log later.
6. Anyone can download the whole log with every proof and recount it, in the browser or with the `sealed-recount` CLI.
7. Poll modes: link or invite roll, one choice, several choices or ranked, several questions, deadlines, automatic opening, live results, changing a vote.
8. A public log page, a page that explains how it works and a page that says plainly what it does not protect.
9. Deploy files for the homelab (a user unit, a Caddyfile, build, smoke and backup scripts), none of them run.
10. It is not a blockchain. One operator runs one server, and the log makes tampering visible rather than impossible.

## How to run it

```
nix develop
npm ci
npm run build
node packages/server/dist/main.js      # http://127.0.0.1:8830/
node packages/recount/dist/cli.js fixtures/bundles/single-5.json
npm run demo                           # a whole poll end to end with three real proofs
```

The three verifier stages, each of which must exit 0:

```
bash gates/run.sh lint
bash gates/run.sh build
bash gates/run.sh test
```

## Artifact hashes

| Artifact | sha256 |
|---|---|
| Circuit bytecode (`packages/zk/artifacts/sealed_ballot.json`), `bytecode_sha256` | `3c46083d589ba6b8e78e5ab8fe72d0def8b10dea008019fc87e497f5cbe5e940` |
| Verification key (`packages/zk/artifacts/sealed_ballot.vk`), `vk_sha256` | `a5ddfaf901c71fe11566b8702ce9c54a4bdf29dab42d3f2f7bb1f5140e33b251` |
| Circuit source (`circuits/sealed_ballot`), `source_sha256` | `211c000a41b348b5e0395f49de6422e103930cb39ddce2519bd1f7d56ecf490e` |

Toolchain: Noir 1.0.0, bb.js 5.3.0, Node 22.23.5. `node packages/recount/dist/cli.js --version` prints
the same two hashes. The server signing key is made per install on first start
(`data/server-key.json`); its key id is shown in every page footer and on `/log`, so it is not
listed here.

`scripts/10.a-repro.sh` checks that the committed circuit artifact is what the source compiles to,
and that two builds from clean give byte identical output (235 files under `packages/*/dist` and
`apps/web/dist`).

## Numbers measured in this run

Measured on 2026-11-27 on the Arch laptop that ran the release pass (Intel i5-8350U, 8 threads,
16 GB), headless Chromium 1248, not on the 4 core thinkpad the gates normally run on.

| What | Phone project | Desktop project |
|---|---|---|
| Prover warm up (`/dev/prover`) | 1985 ms | 2035 ms |
| Prove one ballot in Chromium | 2775 ms | 2791 ms |
| Verify one ballot in Chromium | 729 ms | 520 ms |

- Vote page first load, compressed, before the prover is requested: 137953 bytes of a 153600 byte budget.
- How page: 111821 bytes, honest page: 87566 bytes, each of a 122880 byte budget.
- The release story (`e2e/10.a-release.spec.ts`, five people voting on phones, an unattended invite poll with a deadline, every route in both projects) passed in both projects in 7.7 minutes.
- Test counts: 349 unit and integration tests in 59 files (Vitest), 357 browser test runs over 22 Playwright spec files in two projects, 33 task gates.

## Known limits

These are by design and are explained, with the tests that back each claim, in
[THREAT_MODEL.md](THREAT_MODEL.md) and on the `/honest` page:

- A voter can show someone how they voted. There is no coercion resistance.
- A link poll is one vote per browser, not per person.
- The server could link a join to a ballot by network address and timing.
- A dishonest server could show different logs to different people. There is no outside witness yet.
- The organiser chooses who gets a link.
- With automatic opening or live results, the server holds the key that opens the ballots.
- The ballot secret lives in the browser that voted.
- The order of ballots in the log is public.

## Deferred, and why

- An outside witness for signed log heads. It needs a second party to run one; see section 10 of the threat model.
- The screenshots in `docs/shots/` are full page shots cut at 2200 css pixels on the phone and 2400 on the desktop, so the end of the longest pages (how, honest, verify) is not in them. For the shot only, the fixed wallpaper layer is stretched over the whole page.
- The verify page shows the poll id in its uppercase label style. The id itself is lowercase; copy it from the address bar, not from that label.

## Next steps for Max to deploy

Everything below is in [deploy/README.md](../deploy/README.md), in order. Nothing was deployed by this run.

1. Check the port first: `ss -ltnp | grep -E ':883[0-9]\b'`. On 2026-11-26, 8830 was held by `gosplan-demo`, and the feed picker page was also set up on 8830. Pick a free port if needed and change it in the three places the deploy README lists.
2. Clone the repository to `~/apps/sealed` on the thinkpad and run `bash deploy/build.sh`. Compare the printed hashes with the table above.
3. Install the user units from `deploy/sealed.service` and the Caddy unit, start them, and run `bash deploy/smoke.sh http://127.0.0.1:8835`.
4. Add the Cloudflare tunnel ingress for `sealed.maxisaacs.com` to `http://localhost:8835`.
5. Schedule `deploy/backup.sh` and keep `server-key.json` with the backups. Losing it means a new key id.
6. Retire the old voterchain service as the deploy README describes.
