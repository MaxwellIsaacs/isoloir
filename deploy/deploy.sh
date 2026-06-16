#!/usr/bin/env bash
# Build and deploy VoterChain / Sealed to the server. Run from your laptop, from
# the repo root or anywhere:  deploy/deploy.sh root@your.server.ip
#
# - builds the frontend locally (portable static output)
# - syncs the Rust source and builds the host ON the server (avoids glibc /
#   native-lib cross-compile pain)
# - installs the binary, circuit, systemd unit, and Caddyfile, then restarts
#
# Prereqs on your laptop: node + npm, rsync, ssh. Server must be provisioned
# first with deploy/server-setup.sh.
set -euo pipefail

SERVER="${1:-${SEALED_SERVER:-}}"
if [ -z "$SERVER" ]; then
	echo "usage: deploy/deploy.sh user@host   (or set SEALED_SERVER)" >&2
	exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

APP_DIR="/opt/voterchain"
WEB_DIR="/var/www/sealed"
BUILD_DIR="$APP_DIR/src"

echo "==> [1/5] building frontend (web/dist)"
( cd web && npm ci && npm run build )

echo "==> [2/5] uploading frontend to $SERVER:$WEB_DIR"
rsync -az --delete web/dist/ "$SERVER:/tmp/sealed-web/"
# shellcheck disable=SC2029
ssh "$SERVER" "sudo rsync -a --delete /tmp/sealed-web/ $WEB_DIR/ && sudo chown -R caddy:caddy $WEB_DIR 2>/dev/null || true; rm -rf /tmp/sealed-web"

echo "==> [3/5] syncing Rust source to $SERVER:$BUILD_DIR"
# Only what's needed to build the workspace. Migrations are embedded at compile
# time via sqlx::migrate!, so host/migrations must be present.
rsync -az --delete \
	--include='Cargo.toml' --include='Cargo.lock' \
	--include='core/***' --include='host/***' \
	--include='circuit/target/***' \
	--exclude='*' \
	./ "$SERVER:/tmp/sealed-src/"
ssh "$SERVER" "sudo mkdir -p $BUILD_DIR && sudo rsync -a --delete /tmp/sealed-src/ $BUILD_DIR/ && rm -rf /tmp/sealed-src"

echo "==> [4/5] building host on server (cargo build --release)"
ssh "$SERVER" "bash -lc '
	set -e
	source \$HOME/.cargo/env 2>/dev/null || export PATH=\$HOME/.cargo/bin:\$PATH
	cd $BUILD_DIR
	cargo build --release -p voter-chain-host
	sudo install -m 0755 target/release/voter-chain-host $APP_DIR/voter-chain-host
	sudo install -m 0644 circuit/target/voter_chain_circuit.json $APP_DIR/circuit/voter_chain_circuit.json
	sudo chown -R voterchain:voterchain $APP_DIR/voter-chain-host $APP_DIR/circuit
'"

echo "==> [5/5] installing service + Caddyfile, restarting"
rsync -az deploy/voterchain.service deploy/Caddyfile "$SERVER:/tmp/"
ssh "$SERVER" "bash -lc '
	set -e
	sudo install -m 0644 /tmp/voterchain.service /etc/systemd/system/voterchain.service
	sudo install -m 0644 /tmp/Caddyfile /etc/caddy/Caddyfile
	rm -f /tmp/voterchain.service /tmp/Caddyfile
	sudo systemctl daemon-reload
	sudo systemctl enable --now voterchain
	sudo systemctl restart voterchain
	sudo systemctl reload caddy || sudo systemctl restart caddy
	sleep 1
	sudo systemctl --no-pager --lines=5 status voterchain || true
'"

echo "==> done. Visit https://sealed.maxisaacs.com"
