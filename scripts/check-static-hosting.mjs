#!/usr/bin/env node
// Builds a stand-in app, serves the build from a plain static server under /goal-tracker/ with NO special
// headers (what GitHub Pages gives you), and checks in WebKit that Evolu stores data on disk and still has it
// after a reload and after the browser is closed and reopened.
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { webkit } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-static-'))
const dist = join(work, 'dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.map': 'application/json' }

function findWebKit() {
  if (process.env.WEBKIT_EXECUTABLE) return process.env.WEBKIT_EXECUTABLE
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse() : []
  for (const d of dirs) if (existsSync(join(cache, d, 'pw_run.sh'))) return join(cache, d, 'pw_run.sh')
}

let failed = true
let server
try {
  const build = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--config', 'vite.static.config.ts', '--outDir', dist], { cwd: root, encoding: 'utf8' })
  if (build.status !== 0) throw new Error('build failed:\n' + build.stdout + build.stderr)

  const requests = []
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    requests.push(path)
    if (!path.startsWith('/goal-tracker/')) { res.writeHead(404).end(); return }
    let file = join(dist, path.slice('/goal-tracker/'.length) || 'index.html')
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!file.startsWith(dist) || !existsSync(file)) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file)) // no COOP/COEP on purpose
  }).listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const url = `http://127.0.0.1:${server.address().port}/goal-tracker/`

  const profile = join(work, 'profile')
  const read = async page => {
    await page.waitForFunction(() => window.ready === true, null, { timeout: 60_000 })
    return JSON.parse(await page.textContent('#out'))
  }
  const open = async () => {
    const context = await webkit.launchPersistentContext(profile, { executablePath: findWebKit() })
    const page = await context.newPage()
    page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)))
    return { context, page }
  }

  let { context, page } = await open()
  await page.goto(url + '#write')
  const first = await read(page)
  await page.reload()
  const afterReload = await read(page)
  await context.close()
  ;({ context, page } = await open())
  await page.goto(url)
  const afterRestart = await read(page)
  await context.close()

  const checks = [
    ['wrote a goal', first.titles.length === 1],
    ['still there after a reload', afterReload.titles.join() === 'Survives a reload'],
    ['still there after closing and reopening the browser', afterRestart.titles.join() === 'Survives a reload'],
    ['worked under the /goal-tracker/ sub-path', first.path.startsWith('/goal-tracker/')],
    ['worked without cross-origin isolation headers', first.isolated === false],
    ['every file request stayed under the sub-path', requests.every(p => p.startsWith('/goal-tracker/'))],
  ]
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  failed = checks.some(([, ok]) => !ok)
} catch (error) {
  console.error(error)
} finally {
  server?.close()
  rmSync(work, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
