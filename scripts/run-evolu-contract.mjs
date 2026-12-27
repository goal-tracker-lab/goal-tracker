#!/usr/bin/env node
// Runs the shared store contract against real Evolu inside WebKit. Starts its own local relay and vite
// server, and stops only those two child processes when it finishes.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { webkit } from 'playwright-core'
import { createAppOwner } from '@evolu/common'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RELAY_PORT = 4012
const GUEST_RELAY_PORT = 4013
const LOSSY_RELAY_PORT = 4014
const VITE_PORT = 5198
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-contract-'))
const children = []
const sleep = ms => new Promise(r => setTimeout(r, ms))

function start(name, command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let log = ''
  child.stdout.on('data', d => (log += d))
  child.stderr.on('data', d => (log += d))
  children.push(child)
  return { child, name, log: () => log }
}
async function waitFor(check, what, ms = 30000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await check().catch(() => false)) return
    await sleep(200)
  }
  throw new Error(`timed out waiting for ${what}`)
}
function cleanup() {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM')
  rmSync(work, { recursive: true, force: true })
}

function findWebKit() {
  if (process.env.WEBKIT_EXECUTABLE) return process.env.WEBKIT_EXECUTABLE
  // Playwright's own build when present; otherwise the newest WebKit already in the local cache.
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const cached = existsSync(cache) ? readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse() : []
  for (const dir of cached) {
    const launcher = join(cache, dir, 'pw_run.sh')
    if (existsSync(launcher)) return launcher
  }
  return undefined
}

let failed = true
try {
  const relay = start('relay', join(root, 'node_modules/.bin/evolu-relay'), [], {
    cwd: work, env: { ...process.env, PORT: String(RELAY_PORT) },
  })
  // Our own relay with a guest list holding one owner; the browser suite plays that owner and a stranger.
  const guestSecret = randomBytes(32)
  const guestOwnerId = createAppOwner(new Uint8Array(guestSecret)).id
  const guest = start('guest-list relay', process.execPath, [join(root, 'relay/server.ts')], {
    cwd: work, env: { ...process.env, PORT: String(GUEST_RELAY_PORT), ALLOWED_OWNER_IDS: guestOwnerId },
  })
  // A relay the browser suite can wipe and restart, to show that a lost relay is rebuilt from the devices.
  const lossySecret = randomBytes(32)
  const lossyOwnerId = createAppOwner(new Uint8Array(lossySecret)).id
  let lossy
  const startLossy = async () => {
    const dir = join(work, 'lossy-relay')
    mkdirSync(dir, { recursive: true })
    lossy = start('lossy relay', process.execPath, [join(root, 'relay/server.ts')], {
      cwd: dir, env: { ...process.env, PORT: String(LOSSY_RELAY_PORT), ALLOWED_OWNER_IDS: lossyOwnerId },
    })
    await waitFor(async () => new RegExp(`Started on port ${LOSSY_RELAY_PORT}\\b`).test(lossy.log()), 'lossy relay')
  }
  const wipeLossyRelay = async () => {
    lossy.child.kill('SIGTERM')
    await new Promise(resolve => (lossy.child.exitCode === null ? lossy.child.once('exit', resolve) : resolve()))
    rmSync(join(work, 'lossy-relay'), { recursive: true, force: true })
    await startLossy()
  }
  await startLossy()
  const vite = start('vite', join(root, 'node_modules/.bin/vite'), ['--config', 'vite.contract.config.ts'], { cwd: root })
  await waitFor(() => fetch(`http://127.0.0.1:${VITE_PORT}/`).then(r => r.ok), 'vite')
  await waitFor(async () => new RegExp(`Started on port ${RELAY_PORT}\\b`).test(relay.log()), 'relay on its configured port')
  await waitFor(async () => new RegExp(`Started on port ${GUEST_RELAY_PORT}\\b`).test(guest.log()), 'guest-list relay on its configured port')

  const context = await webkit.launchPersistentContext(join(work, 'profile'), { executablePath: findWebKit() })
  const page = await context.newPage()
  await page.exposeFunction('wipeLossyRelay', wipeLossyRelay)
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)))
  await page.goto(`http://127.0.0.1:${VITE_PORT}/?relay=${encodeURIComponent(`ws://127.0.0.1:${RELAY_PORT}/`)}&guestRelay=${encodeURIComponent(`ws://127.0.0.1:${GUEST_RELAY_PORT}/`)}&guestSecret=${guestSecret.toString('hex')}&lossyRelay=${encodeURIComponent(`ws://127.0.0.1:${LOSSY_RELAY_PORT}/`)}&lossySecret=${lossySecret.toString('hex')}`)
  await page.waitForFunction(() => window.contractDone === true, null, { timeout: 10 * 60_000 })
  const results = await page.evaluate(() => window.contractResults)
  await context.close()

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms}ms)${r.error ? `\n      ${r.error}` : ''}`)
  const bad = results.filter(r => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} passed`)
  failed = bad.length > 0 || results.length === 0
} catch (error) {
  console.error(error)
} finally {
  cleanup()
}
process.exit(failed ? 1 : 0)
