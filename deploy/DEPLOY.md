# Deploying Sealed to Hetzner

A single small VM runs everything: Caddy (TLS + static frontend) in front of the
Rust API host, with `bb` installed for real proof verification and SQLite on
disk for persistence.

```
browser ──https──> Caddy ─┬─ /api/*  ──> voter-chain-host (127.0.0.1:3000) ──> bb, sqlite
                          └─ /*       ──> /var/www/sealed  (built frontend + circuit)
```

## Why HTTPS is required (not optional)

The frontend generates each voter's secret with `crypto.getRandomValues` and
uses `navigator.clipboard`. Both only exist in a **secure context** — i.e. HTTPS
or `localhost`. Over plain `http://<ip>` they are `undefined` and registration /
proving breaks. Caddy provisions a Let's Encrypt cert automatically, which is the
whole reason it's in the stack.

## Why `bb` must be installed

`host/src/verifier.rs` falls back to `Ok(true)` (accept every proof) and
`host/src/pedersen.rs` falls back to SHA-256 when `bb` is missing — silently
disabling the anonymity guarantee. `server-setup.sh` installs `bb` to
`/opt/voterchain/.bb/bb`; the systemd unit sets `HOME=/opt/voterchain` so the
host finds it. Confirm `bb --version` works after setup.

## One-time setup

1. **Create the VM** (Hetzner CX22 or similar, Ubuntu 22.04/24.04).

2. **Point DNS:** an `A` record for `sealed.maxisaacs.com` → the server IP. Wait
   for it to resolve before deploying (Caddy needs it to issue the cert).

3. **Provision the box** (installs toolchain, bb, Caddy, users, dirs):
   ```bash
   scp deploy/server-setup.sh root@SERVER:/tmp/
   ssh root@SERVER 'sudo bash /tmp/server-setup.sh'
   ```

## Deploy (repeatable)

From your laptop, at the repo root:
```bash
deploy/deploy.sh root@SERVER          # or: SEALED_SERVER=root@SERVER deploy/deploy.sh
```
This builds the frontend locally, syncs the Rust source and builds the host on
the server, installs the binary + circuit + systemd unit + Caddyfile, and
restarts. Re-run it any time to ship a new version.

Visit **https://sealed.maxisaacs.com**.

## Verifying the demo end-to-end

```bash
# API is up behind TLS
curl -s https://sealed.maxisaacs.com/api/elections -X POST \
  -H 'content-type: application/json' \
  -d '{"question":"ship it?","options":["yes","no"],"voter_count":5}'

# host logs
ssh root@SERVER 'journalctl -u voterchain -n 50 --no-pager'
```
Then in a browser: create an election → register a voter → open voting → cast a
vote (this runs the real prover in the browser and the real `bb` verifier on the
server) → view results. Restart the service and confirm the election is still
there:
```bash
ssh root@SERVER 'sudo systemctl restart voterchain'
```

## Config reference (systemd unit)

| Env | Default | Meaning |
|-----|---------|---------|
| `BIND_ADDR` | `127.0.0.1:3000` | where the host listens (behind Caddy) |
| `CIRCUIT_PATH` | `/opt/voterchain/circuit/voter_chain_circuit.json` | circuit the verifier loads |
| `DATABASE_URL` | `sqlite:///var/lib/voterchain/voterchain.db?mode=rwc` | persistent store |
| `HOME` | `/opt/voterchain` | so `bb` is found at `$HOME/.bb/bb` |

## Backups

The entire election state is one SQLite file: `/var/lib/voterchain/voterchain.db`.
Back it up with `sqlite3 .../voterchain.db ".backup /path/out.db"` or just copy it
while the service is stopped.

## Known gaps before this is "production" (not blockers for a demo)

- The host still *runs* in `bb`-missing mode instead of refusing to boot
  (NEXT_STEPS P0 #2). For a real deployment, gate the fallbacks behind a feature
  flag and fail closed.
- No rate limiting / body-size caps yet (NEXT_STEPS P0 #4).
- Single VM, single SQLite file — fine for one design partner, not for scale.
