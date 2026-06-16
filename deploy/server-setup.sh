#!/usr/bin/env bash
# One-time provisioning for a fresh Hetzner (Ubuntu/Debian) box.
# Run as root ON THE SERVER:  sudo bash server-setup.sh
#
# Installs: build toolchain, bb (Barretenberg), Caddy, the `voterchain` service
# user, and the directory layout the systemd unit and Caddyfile expect.
# Idempotent — safe to re-run.
set -euo pipefail

DOMAIN="sealed.maxisaacs.com"
APP_DIR="/opt/voterchain"
DATA_DIR="/var/lib/voterchain"
WEB_DIR="/var/www/sealed"

echo "==> apt deps"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git build-essential pkg-config libssl-dev rsync ca-certificates debian-keyring debian-archive-keyring apt-transport-https

echo "==> service user + directories"
id -u voterchain >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin voterchain
mkdir -p "$APP_DIR" "$DATA_DIR" "$WEB_DIR" "$APP_DIR/circuit"
chown -R voterchain:voterchain "$APP_DIR" "$DATA_DIR"

echo "==> Rust toolchain (system-wide, for building the host on this box)"
if ! command -v cargo >/dev/null 2>&1; then
	curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
fi
# shellcheck disable=SC1090
source "$HOME/.cargo/env" 2>/dev/null || export PATH="$HOME/.cargo/bin:$PATH"

echo "==> bb (Barretenberg) for the voterchain user at $APP_DIR/.bb/bb"
if [ ! -x "$APP_DIR/.bb/bb" ]; then
	# bbup installs bb under $HOME/.bb; run it with HOME pointed at the app dir.
	curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/master/barretenberg/cpp/scripts/install_bb.sh | HOME="$APP_DIR" bash
	chown -R voterchain:voterchain "$APP_DIR/.bb"
fi
"$APP_DIR/.bb/bb" --version || echo "WARNING: bb did not report a version — verify the install"

echo "==> Caddy"
if ! command -v caddy >/dev/null 2>&1; then
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
	apt-get update -y
	apt-get install -y caddy
fi

echo "==> firewall (allow ssh + http + https)"
if command -v ufw >/dev/null 2>&1; then
	ufw allow OpenSSH || true
	ufw allow 80,443/tcp || true
fi

cat <<EOF

==> Server prepared.

Next steps:
  1. Point DNS:  $DOMAIN  A  -> this server's IP
  2. From your laptop, run:  deploy/deploy.sh
     (builds + uploads the host binary, circuit, and frontend, then restarts)

bb:        $APP_DIR/.bb/bb
app dir:   $APP_DIR
data dir:  $DATA_DIR   (sqlite db lives here)
web root:  $WEB_DIR
EOF
