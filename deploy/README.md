# Deploying Sealed on homelab-thinkpad

Nothing in this directory has been deployed. The automated run that wrote these files did not
start, stop, enable or edit any systemd unit, did not use sudo, and did not touch
`/home/max/voterchain` or its services. Every command below is for Max to run.

What runs where:

| Piece            | Address              | How                                            |
| ---------------- | -------------------- | ---------------------------------------------- |
| Sealed server    | `127.0.0.1:8830`     | user unit `sealed.service` (`deploy/sealed.service`) |
| Caddy for Sealed | `127.0.0.1:8835`     | user unit `sealed-caddy.service`, config `deploy/Caddyfile` |
| Public hostname  | `sealed.maxisaacs.com` | Cloudflare tunnel ingress to `http://localhost:8835` |

## Port check (read this first)

`/home/max/infra/PORTS.md` does not list 8830, so on paper it is free. But on 2026-11-26 the port
was already in use: `127.0.0.1:8830` is held by the rootless podman container
`gosplan-demo_web_1` (compose project `~/apps/gosplan-demo`), which is not registered in
`PORTS.md`. Ports 8831 to 8834 were also listening. 8835 was free and is used for Sealed's Caddy.

Before step 1, check again:

```
ss -ltnp | grep -E ':883[0-9]\b'
```

If `gosplan-demo` still holds 8830, either move it (and register it), or pick another free port
for Sealed and change it in three places: `SEALED_PORT=` in `sealed.service`, the
`reverse_proxy 127.0.0.1:8830` line in `Caddyfile`, and the `PORTS.md` row.

## Deploy, in order

The steps assume the checkout lives at `~/apps/sealed`. If it lives elsewhere, change
`WorkingDirectory=` and the path after `develop` in `sealed.service`.

1. Build with the pinned toolchain. This prints the circuit artifact hashes from
   `packages/zk/artifacts/manifest.json`; keep them for comparison with the recount CLI.

   ```
   cd ~/apps/sealed
   git pull
   deploy/build.sh
   ```

2. Make the data and cache directories (the unit's `ReadWritePaths=` needs them to exist) and
   install the unit:

   ```
   mkdir -p -m 700 ~/sealed-data ~/.cache/sealed-crs
   mkdir -p ~/.config/systemd/user
   cp deploy/sealed.service ~/.config/systemd/user/sealed.service
   ```

3. Fill the public origin. Edit `~/.config/systemd/user/sealed.service` and set

   ```
   Environment=SEALED_PUBLIC_ORIGIN=https://sealed.maxisaacs.com
   ```

4. Reload, enable and start, then watch it come up:

   ```
   systemctl --user daemon-reload
   systemctl --user enable --now sealed.service
   systemctl --user status sealed.service
   journalctl --user -u sealed.service -f     # wait for "sealed listening on http://127.0.0.1:8830"
   curl -s http://127.0.0.1:8830/api/health   # "verifier":"ready" once the verifier has warmed up
   ```

   The first start downloads the proving reference string into `~/.cache/sealed-crs`.

5. Add the Caddy block. `deploy/Caddyfile` is a complete config for a Caddy of its own on
   `127.0.0.1:8835` (the homelab convention: one Caddy per app). It keeps COOP and COEP from the
   app (the old voterchain Caddyfile stripped them; this one does not), writes no access log, sets
   `X-Forwarded-For` from `Cf-Connecting-IP`, compresses everything but `text/event-stream`, and
   flushes server-sent events at once.

   ```
   caddy validate --config ~/apps/sealed/deploy/Caddyfile --adapter caddyfile
   cat > ~/.config/systemd/user/sealed-caddy.service <<'UNIT'
   [Unit]
   Description=Caddy for Sealed on 127.0.0.1:8835
   After=sealed.service

   [Service]
   ExecStart=%h/.nix-profile/bin/caddy run --config %h/apps/sealed/deploy/Caddyfile --adapter caddyfile
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=default.target
   UNIT
   systemctl --user daemon-reload
   systemctl --user enable --now sealed-caddy.service
   ```

   The name `caddy-sealed.service` is already taken by the old voterchain Caddy, which is why
   this one is `sealed-caddy.service`.

6. Register the ports in `/home/max/infra/PORTS.md` (and commit it in `~/infra`):

   ```
   | 8830 | sealed (server, ~/apps/sealed, 127.0.0.1 only) | user unit sealed |
   | 8835 | sealed caddy (sealed.maxisaacs.com tunnel target) | user unit sealed-caddy |
   ```

   While there, add the row `gosplan-demo` is missing, if it still holds a port.

7. Point the tunnel. In `~/.cloudflared/config.yml` the `sealed.maxisaacs.com` ingress currently
   goes to `http://localhost:8080` (the old voterchain Caddy). Back the file up, change it to

   ```
   - hostname: sealed.maxisaacs.com
     service: http://localhost:8835
   ```

   and restart cloudflared the way you normally do. The DNS record already exists.

8. Run the smoke test, first on loopback, then through the tunnel:

   ```
   deploy/smoke.sh http://127.0.0.1:8830
   deploy/smoke.sh https://sealed.maxisaacs.com
   ```

   It checks that health is ready, the key endpoint answers, the security headers (COOP, COEP,
   CORP, CSP, Referrer-Policy, nosniff, Permissions-Policy) are present, runs a whole poll with
   real proofs over HTTP (`scripts/8.c-remote-demo.mts`), and checks the downloaded bundle with
   the built recount CLI. It exits 0 only if every step passes. Each run leaves one small closed
   poll ("Smoke test: where should we eat?") on the target.

## Rolling back

- Sealed only: `systemctl --user disable --now sealed.service sealed-caddy.service`, then put
  the tunnel ingress back to its previous value (`config.yml` backup from step 7) and restart
  cloudflared. The old voterchain units were never stopped, so the old site answers again.
- A bad build: `git checkout <previous commit>`, `deploy/build.sh`,
  `systemctl --user restart sealed.service`. The data directory is not touched by a build.
- A bad data change: stop `sealed.service`, restore the newest backup (below) into
  `~/sealed-data`, start it again.

## What to back up

Everything that matters is in `~/sealed-data`:

- `sealed.db` (with `sealed.db-wal` and `sealed.db-shm` while it runs): polls, rolls, ballots,
  the signed log.
- `server-key.json`: the server signing key. Losing it means new bundles carry a new key id;
  leaking it lets someone sign as the server. Keep backups private.

`deploy/backup.sh` takes an online copy of the database (`sqlite3 .backup` semantics through
`node:sqlite`, safe while the server runs) and the key into a dated directory, mode 0700, files
mode 0600:

```
deploy/backup.sh ~/sealed-data ~/backups/sealed
```

`~/.cache/sealed-crs` is a download cache and needs no backup.

## Retiring the old voterchain

This run did not touch any of the following: it did not stop, disable, edit or read-write them.
Retire them only after step 8 passes through the tunnel.

User units (in `~/.config/systemd/user/`):

- `voterchain.service`: the old server, `~/voterchain/src/target/release/voter-chain-host`,
  bound to `127.0.0.1:3010`, database `~/voterchain/voterchain.db`.
- `caddy-sealed.service`: Caddy with `~/voterchain/Caddyfile` on port 8080 (the current
  `sealed.maxisaacs.com` tunnel target; it strips COOP and COEP).
- `caddy-voterchain-site.service`: Caddy with `~/voterchain/site/Caddyfile`.

Paths: `~/voterchain` (`src`, `web`, `site`, `site.bak-2026-11-22`, `Caddyfile`, `voterchain.db`),
and port 8871 (tailnet address, served by `caddy-voterchain-site.service`).

When ready:

```
systemctl --user disable --now voterchain.service caddy-sealed.service caddy-voterchain-site.service
tar -C ~ -czf ~/archive/voterchain-$(date +%F).tar.gz voterchain
```

Then remove the three unit files, run `systemctl --user daemon-reload`, drop the 3010, 8080 and
8871 rows from `PORTS.md` if they are there, and delete `~/voterchain` once the archive is checked.
