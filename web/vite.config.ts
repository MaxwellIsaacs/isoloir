import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// COEP dropped entirely — bb.js ships WASM as an inlined data URL
// which Firefox refuses to fetch() under either require-corp or
// credentialless. Without COEP we lose SharedArrayBuffer (threads),
// so bb.js falls back to single-threaded proving (~5s vs ~1s).
const coopCoep = {}

export default defineConfig({
  plugins: [react(), nodePolyfills()],
  optimizeDeps: {
    esbuildOptions: { target: 'esnext' },
    exclude: ['@aztec/bb.js', '@noir-lang/noir_js'],
  },
  build: { target: 'esnext' },
  server: {
    headers: coopCoep,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: false,
        configure: (proxy) => {
          // Strip COEP from backend responses so the proxied doc chain stays COEP-free.
          proxy.on('proxyRes', (proxyRes) => {
            delete proxyRes.headers['cross-origin-embedder-policy']
            delete proxyRes.headers['cross-origin-opener-policy']
          })
        },
      },
    },
  },
  preview: { headers: coopCoep },
})
