// AGGREGATOR: written once by task 1.a. Only task 7.a may edit this file.
// Runs the build steps in order and stops on the first failure.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const tsc = resolve(root, 'node_modules/typescript/bin/tsc');
const vite = resolve(root, 'node_modules/vite/bin/vite.js');

function step(label, args, cwd = root) {
  process.stdout.write(`build: ${label}\n`);
  const r = spawnSync(node, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) {
    process.stderr.write(`build: step failed: ${label}\n`);
    process.exit(r.status ?? 1);
  }
}

if (existsSync(resolve(root, 'scripts/compile-circuit.mjs'))) {
  step('circuit artifact check', ['scripts/compile-circuit.mjs', '--check']);
}
for (const pkg of ['protocol', 'zk', 'server', 'recount']) {
  step(`tsc packages/${pkg}`, [tsc, '-p', `packages/${pkg}/tsconfig.json`]);
}
step('vite build apps/web', [vite, 'build'], resolve(root, 'apps/web'));
step('bundle budgets', ['scripts/check-budgets.mjs']);
