# Sealed

Anonymous polls with a tamper-evident log. Type a question, share a link, vote with one tap.

This repository is being built by an automated run from `docs/SPEC.md`.

- Toolchain: `nix develop` (pinned Node 22 and Playwright Chromium), then `npm ci`.
- Gates: `bash gates/run.sh test`, `bash gates/run.sh lint`, `bash gates/run.sh build`.
- `legacy/` and `design/` are read-only reference material.
