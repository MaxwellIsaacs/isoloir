#!/usr/bin/env bash
set -euo pipefail
# Backs up a Sealed data directory: an online copy of the SQLite database (sqlite3 .backup
# semantics, through node:sqlite) and server-key.json, into <target>/sealed-<date>, mode 0700.
# Safe while the server runs.
#
#   deploy/backup.sh [data-dir] [target-dir]
#   defaults: ~/sealed-data and ~/backups/sealed
data="${1:-$HOME/sealed-data}"
target="${2:-$HOME/backups/sealed}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  if command -v nix >/dev/null 2>&1; then
    flake_dir="$(mktemp -d)"
    cp "$root/flake.nix" "$root/flake.lock" "$flake_dir/"
    nix --extra-experimental-features 'nix-command flakes' develop "path:$flake_dir" \
      --command bash "$root/deploy/backup.sh" "$data" "$target" && rc=0 || rc=$?
    rm -rf "$flake_dir"
    exit "$rc"
  fi
  echo "backup.sh: node not found" >&2
  exit 1
fi

[ -f "$data/sealed.db" ] || { echo "backup.sh: $data/sealed.db not found" >&2; exit 1; }
[ -f "$data/server-key.json" ] || { echo "backup.sh: $data/server-key.json not found" >&2; exit 1; }

umask 077
mkdir -p "$target"
chmod 700 "$target"
dest="$target/sealed-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$dest"
chmod 700 "$dest"

node --no-warnings - "$data/sealed.db" "$dest/sealed.db" <<'JS'
const { DatabaseSync, backup } = await import('node:sqlite');
const [src, dst] = process.argv.slice(2);
const db = new DatabaseSync(src, { readOnly: true });
if (typeof backup === 'function') {
  await backup(db, dst);
} else {
  db.prepare('VACUUM INTO ?').run(dst);
}
db.close();
// A standalone copy: no WAL sidecar files next to it.
const check = new DatabaseSync(dst);
check.exec('PRAGMA journal_mode = DELETE');
const row = check.prepare('PRAGMA integrity_check').get();
check.close();
if (!row || Object.values(row)[0] !== 'ok') throw new Error('the backup copy failed its integrity check');
JS
cp "$data/server-key.json" "$dest/server-key.json"
chmod 600 "$dest/sealed.db" "$dest/server-key.json"
echo "backup written to $dest"
ls -l "$dest"
