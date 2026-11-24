# Sealed

Sealed is a trust-the-organiser anonymous poll with a tamper-evident log: one operator runs the server, each ballot carries a zero-knowledge proof of membership on the poll's roll, and the whole log can be downloaded and recounted offline. It is not a blockchain.

## Setup

```
nix develop        # pinned Node 22, npm, Playwright Chromium
npm ci
```

## Gates

```
bash gates/run.sh lint    # tsc, eslint, copy lint, skip lint
bash gates/run.sh build   # circuit check, tsc builds, vite build, bundle budgets
bash gates/run.sh test    # vitest, Playwright e2e, then every gates/*.gate.sh
```

`npm run dev` starts the server (port 8830) under `tsx watch` and the Vite dev server with an `/api` proxy.

## Layout

| Path | What |
|---|---|
| `flake.nix`, `flake.lock` | Toolchain pin (seed, locked). |
| `nightrunner.toml`, `gates/run.sh` | Gate configuration and driver (seed, locked). |
| `gates/<task>.gate.sh` | One acceptance gate per task. |
| `package.json`, `package-lock.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `playwright.config.ts` | Workspace configuration. |
| `circuits/sealed_ballot/` | The Noir circuit (seed). |
| `packages/protocol/` | `@sealed/protocol`: pure TypeScript, runs in Node and browsers. |
| `packages/zk/` | `@sealed/zk`: circuit artifact, Pedersen, tree, prove, verify. |
| `packages/server/` | `@sealed/server`: Hono app, `node:sqlite` store, ledger, routes. |
| `packages/recount/` | `@sealed/recount`: the offline recount CLI. |
| `apps/web/` | Vite and Preact app, all routes. |
| `e2e/` | Playwright specs, `e2e/<task>-*.spec.ts`. |
| `scripts/` | Build, circuit compile, copy lint, budgets. |
| `deploy/` | systemd user unit, Caddyfile, smoke script. |
| `docs/` | `SPEC.md`, `PROTOCOL.md`, `THREAT_MODEL.md`. |
| `design/`, `legacy/` | Read-only reference (seed). |
