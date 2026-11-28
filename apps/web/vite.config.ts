import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// The circuit artifacts are served from /zk/ (createZk's default base): the build emits them into
// dist/zk and the dev server answers /zk/<name> from packages/zk/artifacts.
const artifactDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/zk/artifacts');
const ARTIFACTS = ['sealed_ballot.json', 'sealed_ballot.vk', 'manifest.json'];
const zkArtifacts: Plugin = {
  name: 'sealed-zk-artifacts',
  generateBundle() {
    for (const name of ARTIFACTS) {
      this.emitFile({ type: 'asset', fileName: `zk/${name}`, source: readFileSync(resolve(artifactDir, name)) });
    }
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const m = /^\/zk\/([a-z_.]+)(?:\?.*)?$/.exec(req.url ?? '');
      if (!m || !ARTIFACTS.includes(m[1]!)) return next();
      res.setHeader('Content-Type', m[1]!.endsWith('.json') ? 'application/json' : 'application/octet-stream');
      res.end(readFileSync(resolve(artifactDir, m[1]!)));
    });
  },
};

export default defineConfig({
  plugins: [preact(), zkArtifacts],
  // The manifest lets the server preload the vote route's chunks and lets scripts/check-budgets.mjs
  // measure each route's eager payload (task 9.a).
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, manifest: true },
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['@aztec/bb.js', '@noir-lang/noir_js', '@noir-lang/noirc_abi', '@noir-lang/acvm_js'],
  },
  server: {
    headers: isolation,
    proxy: {
      '/api': 'http://127.0.0.1:8830',
      '/.well-known': 'http://127.0.0.1:8830',
    },
  },
  preview: { headers: isolation },
});
