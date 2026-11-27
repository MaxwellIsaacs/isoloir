# Operating Sealed

This is the runbook for whoever runs a Sealed server. Install steps for the homelab (unit file,
Caddy, tunnel, port check, retiring the old voterchain) are in [deploy/README.md](../deploy/README.md).
This document does not repeat them and does not contradict them. Protocol details are in
[PROTOCOL.md](PROTOCOL.md); what the server can and cannot do to voters is in
[THREAT_MODEL.md](THREAT_MODEL.md).

## 1. Configuration

All configuration is by environment variable. Nothing secret is read from the environment. A bad
value stops the process at start with a message naming the variable.

| Variable | Default | Meaning |
|---|---|---|
| `SEALED_PORT` | `8830` | TCP port. `0` picks a free port and prints it. |
| `SEALED_HOST` | `127.0.0.1` | Bind address. Keep it on loopback behind a proxy. |
| `SEALED_DATA_DIR` | `./data` | Directory for the database and the signing key. Created with mode 0700. |
| `SEALED_PUBLIC_ORIGIN` | unset | `https://host` used in share links and Open Graph tags. Must be a bare origin. |
| `SEALED_TRUST_PROXY` | `0` | `1` takes the client address from the first `X-Forwarded-For` entry for rate limiting. Only behind a proxy you control. |
| `SEALED_VERIFY_CONCURRENCY` | `2` | Proof verifications at once, 1 to 8. |
| `SEALED_VERIFY_QUEUE_MAX` | `200` | Verifications allowed to wait; one more gets `503 verifier_unavailable`. |
| `SEALED_LIMIT_CREATE` | `10` | Poll creations per client per hour. |
| `SEALED_LIMIT_JOIN` | `60` | Joins per client per hour across all polls. |
| `SEALED_LIMIT_JOIN_PER_POLL` | `10` | Joins per client per poll per hour. |
| `SEALED_LIMIT_BALLOT` | `60` | Ballots and revotes per client per hour. |
| `SEALED_LIMIT_ADMIN` | `120` | Close, unseal and admin reads per client per hour. |
| `SEALED_LIMIT_READ` | `600` | API `GET` requests per client per minute. |
| `SEALED_WEB_DIR` | `apps/web/dist` | Built web app directory. |
| `CRS_PATH` | `~/.bb-crs` | Where `bb.js` caches the proving reference string (the unit sets `~/.cache/sealed-crs`). |
| `SEALED_ALLOW_TEST_CLOCK`, `SEALED_CLOCK_OFFSET_MS` | off | Test facility. Leave unset in production. |

A limit of `0` refuses every request in that bucket.

## 2. The data directory

`SEALED_DATA_DIR` holds two things that matter:

- `sealed.db` (plus `sealed.db-wal` and `sealed.db-shm` while the server runs): every poll, roll,
  ballot, log entry and checkpoint. SQLite in WAL mode with `synchronous = FULL`.
- `server-key.json`: the Ed25519 signing key, mode 0600, created on first start. Its `key_id` is in
  every checkpoint, receipt and bundle.

Back up both. Use `deploy/backup.sh [data-dir] [target-dir]`; it takes an online copy of the
database that is safe while the server runs, and copies the key, into a dated directory with mode
0700.

Losing the key orphans every receipt. The server would make a new key on the next start and sign
with a new `key_id`. Old receipts and bundles would still verify against the old public key, if
someone saved it, but the live `/.well-known/sealed-key.json` would no longer match them, and the
`/log` and `/p/:id/verify` pages would flag every old receipt. A key file that exists but is
unreadable or inconsistent stops startup rather than silently making a new key.

Leaking the key lets someone sign checkpoints as this server. Keep backups private.

The reference string cache (`CRS_PATH`) is a download cache and needs no backup.

## 3. Running behind Caddy

`deploy/Caddyfile` is the reference configuration. The rules it follows, and that any other proxy
must follow too:

- Do not remove or rewrite the app's headers. The browser prover needs
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on
  the HTML; without them `SharedArrayBuffer` is unavailable and proving falls back to one thread
  or fails. The old voterchain Caddyfile stripped them. Also keep `Content-Security-Policy`,
  `Cross-Origin-Resource-Policy`, `Referrer-Policy`, `X-Content-Type-Options` and
  `Permissions-Policy`.
- Write no access log. The point of the privacy rules is that no address is written anywhere.
- Set `X-Forwarded-For` to the real client address and run the server with
  `SEALED_TRUST_PROXY=1`. Without it every client shares one rate limit key (the proxy's address)
  and the limits bite everyone at once. With it but without a proxy, a client can pick its own key
  and the limits mean nothing. Behind a Cloudflare tunnel the client address is in
  `Cf-Connecting-IP`; the Caddyfile copies it.
- Do not compress `text/event-stream` and flush it at once, or live results stall.
- Terminate TLS at the proxy or the tunnel. The server speaks plain HTTP on loopback.

Check with `deploy/smoke.sh <origin>`: health, key, headers, a whole poll with real proofs, and a
recount of the downloaded bundle.

## 4. Logs

The server writes one JSON line per event to stderr (`journalctl --user -u sealed.service`).
Fields: `t`, `level`, `event`, and event-specific fields such as a poll count or an error name.

The logs never contain: client addresses, user agents, `X-Forwarded-For`, poll ids, questions,
option text, admin tokens, seal keys, ballot contents. The logger refuses the address fields by
name (`packages/server/src/logger.ts`), and the security suite checks a full session's log
(test `8.a no response and no log line of a full voting session contains the client address or
user agent`).

The line `sealed listening on http://127.0.0.1:8830` means the self-test passed and the server is
up. A `fatal` line with a reason means it refused to start; see section 7.

## 5. Upgrades and the circuit-hash rule

Upgrade: `git pull`, `deploy/build.sh`, restart the unit. A build never touches the data directory.
Roll back by checking out the previous commit and building again.

Every poll entry records the circuit it was made with: `noir`, `bb`, `bytecode_sha256` and
`vk_sha256` (see `packages/zk/artifacts/manifest.json`; `deploy/build.sh` prints them). A
recount compares those four fields with its own artifact and stops at step `circuit` if they differ.

So: a new circuit means old bundles need the old recount tool. If an upgrade changes the circuit
artifact, keep the previous release's `sealed-recount` available (a tagged commit is enough) and
tell people which tool to use for polls created before the change. The server will also refuse
ballots for a poll whose circuit is not the one it loaded, because the proof format differs, so
close or finish open polls before such an upgrade. A change to anything else (web app, server,
proxy) does not affect old bundles.

Check `sealed-recount --version` against the hashes in a bundle's entry 0 when in doubt.

## 6. Rate limit tuning

The limits are per client key, which is per address when `SEALED_TRUST_PROXY` is set correctly.
Symptoms and knobs:

- Many people vote from one network (an office, a school, a venue). They share one address and
  one key. Raise `SEALED_LIMIT_JOIN_PER_POLL` and `SEALED_LIMIT_JOIN` first, then
  `SEALED_LIMIT_BALLOT`. The response to a refused request is `429` with `Retry-After`.
- Pages feel slow during a busy poll. Each verification takes about a second of CPU. Raise
  `SEALED_VERIFY_CONCURRENCY` up to the core count minus one. Reads are never blocked by
  verification.
- `503 verifier_unavailable` under load means the queue is full. Raise `SEALED_VERIFY_QUEUE_MAX`
  or add cores.
- An abusive address. Lower `SEALED_LIMIT_CREATE`. Blocking by address belongs in the proxy, not
  here; the server does not see addresses except to key the limiter.

Limits live in memory and reset on restart. A change needs a restart.

## 7. What to do if

### The verifier fails its self-test

The process logs `fatal` and exits non-zero before listening. The unit restarts it every 5 seconds
and it fails again. Causes, in order of likelihood:

1. The build is incomplete or mixed. Run `deploy/build.sh` again and compare the printed hashes
   with `packages/zk/artifacts/manifest.json`.
2. The checkout is dirty. `git status` in the deploy directory should be clean.
3. The reference string cache is corrupt. Delete the directory named by `CRS_PATH` and restart;
   the first start downloads it again.
4. Memory. The verifier needs a few hundred MB at start. Check `free -m`.

Do not work around it. There is no flag that starts the server without a working verifier, by
design.

### A voter reports a failed receipt check

The verify page names one of five failures. What each means:

- `bad_signature`: the receipt's checkpoint or the current head was not signed by this server's
  key. Either the receipt was edited, or the server key changed (section 2). Check
  `/.well-known/sealed-key.json` against the `key_id` in the receipt.
- `entry_missing` or `log_shrank`: the log is shorter than the receipt says. Restore from backup if
  the database was rolled back. If it was not, the server has dropped an entry it signed for; that
  is the thing receipts exist to catch, and the voter is right.
- `entry_changed`: the entry at that position has a different hash. Same conclusion.
- `log_rewritten`: the chain from the receipt's head to the current head does not hold.

First confirm the voter is checking against the right poll and the right server. Then compare the
receipt's checkpoint with your own copy of the log (`GET /api/polls/:id/entries`) using
`sealed-recount` on a fresh bundle. If the recount passes but the receipt does not, the voter was
shown a different log than the one you hold, and you should assume the worst about your server or
your proxy until you know why.

### The disk fills

The server refuses writes (`500` on appends, reads keep working) and SQLite may leave the WAL
large. Steps:

1. Free space elsewhere first. Never delete `sealed.db`, `sealed.db-wal` or `server-key.json`.
2. Restart the unit so SQLite checkpoints the WAL into the main file.
3. Run `deploy/backup.sh` and confirm the copy opens.
4. Reference string caches and `~/.cache/nix` are safe to delete; they are rebuilt.

Sizes to expect: each ballot adds about 20 KB (the proof is 14,656 bytes). A poll of 500 ballots is
about 10 MB. The server log grows by one small entry per poll created, closed and tallied.

### The server will not start for another reason

Read the `fatal` line. A bad environment value names the variable. A key file problem names the
file. A port in use is reported by Node. `deploy/README.md` lists the port collision found on the
homelab.
