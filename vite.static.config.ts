import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// Builds the stand-in app the way the real one will be built for GitHub Pages: a static folder under a sub-path.
export default defineConfig({
  root: fileURLToPath(new URL('./tests/static-site', import.meta.url)),
  base: '/goal-tracker/',
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm', '@evolu/sqlite-wasm'] },
  build: { target: 'es2023', emptyOutDir: true },
})
