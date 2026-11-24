import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [preact()],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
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
