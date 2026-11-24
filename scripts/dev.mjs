// Dev: the server under tsx watch and Vite dev with a proxy for /api.
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const children = [
  spawn(node, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), 'watch', 'packages/server/src/main.ts'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, SEALED_PORT: process.env.SEALED_PORT ?? '8830' },
  }),
  spawn(node, [resolve(root, 'node_modules/vite/bin/vite.js')], { cwd: resolve(root, 'apps/web'), stdio: 'inherit' }),
];
const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children.forEach((c) => c.on('exit', (code) => { stop(); process.exit(code ?? 0); }));
