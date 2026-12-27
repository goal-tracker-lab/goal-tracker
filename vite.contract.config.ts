import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// Serves the browser build of the Evolu contract. `vitest` is aliased to a small shim so the very same
// contract file that runs against MemoryStore in Node also runs against Evolu inside WebKit.
export default defineConfig({
  root: fileURLToPath(new URL('./tests/browser', import.meta.url)),
  resolve: { alias: { vitest: fileURLToPath(new URL('./tests/browser/shim.ts', import.meta.url)) } },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm', '@evolu/sqlite-wasm'] },
  server: { host: '127.0.0.1', port: 5198, strictPort: true, fs: { allow: [fileURLToPath(new URL('.', import.meta.url))] } },
})
