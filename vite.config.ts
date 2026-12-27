import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Writes the service worker into the build with the list of every built file, so the whole app is cached on
 * install and works offline from the first visit. The cache name is a hash of every file's name and contents.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist'
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    closeBundle() {
      const files: string[] = []
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name)
          if (statSync(path).isDirectory()) walk(path)
          else files.push(relative(outDir, path).split('\\').join('/'))
        }
      }
      walk(outDir)
      const list = files.filter(f => f !== 'sw.js').sort()
      // Names and contents, so a changed file with the same size still gets a new cache.
      const digest = createHash('sha256')
      for (const f of list) digest.update(f).update('\0').update(readFileSync(join(outDir, f))).update('\0')
      const source = readFileSync(new URL('./src/app/sw.js', import.meta.url), 'utf8')
        .replaceAll('__FILES__', JSON.stringify(list))
        .replaceAll('__VERSION__', digest.digest('hex').slice(0, 16))
      writeFileSync(join(outDir, 'sw.js'), source)
    },
  }
}

/**
 * GitHub Pages cannot send headers, so the content security policy goes in a meta tag of the built page (not in dev,
 * where Vite injects inline scripts). Everything the app loads is its own file; the only network use is the user's
 * relay (wss://, or ws:// to this computer for testing). Wasm needs 'wasm-unsafe-eval'. No inline script or style element; style attributes are allowed (the progress bars set a width) because they cannot run code.
 */
const policy = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'",
  "connect-src 'self' wss: ws://localhost:* ws://127.0.0.1:*", "img-src 'self' data: blob:", "style-src 'self'", "style-src-attr 'unsafe-inline'",
  "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'none'",
].join('; ')
function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler: html => html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`) },
  }
}

// Relative base: the same build works at /goal-tracker/ on GitHub Pages or at the root of any static host.
export default defineConfig({
  base: './',
  plugins: [contentSecurityPolicy(), serviceWorker()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm', '@evolu/sqlite-wasm'] },
  build: { target: 'es2023', emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5173 },
})
