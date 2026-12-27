#!/usr/bin/env node
// Runs the built app in REAL iOS Safari inside the Xcode Simulator and walks the whole product, including pairing
// with a desktop WebKit device through a local relay and reopening the app offline. Needs a booted simulator
// (default: iPhone 17 Pro; override with SIM_UDID). Screenshots and a log go to the folder in argv[2].
// The in-page driver is scripts/ios-sim/selftest.js. Stops only the processes and servers it started.
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { webkit } from 'playwright-core'
import { serveStatic } from './lib/static-server.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(process.argv[2] ?? join(tmpdir(), 'goal-tracker-ios'))
mkdirSync(out, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-ios-'))
const UDID = process.env.SIM_UDID ?? '5B518264-C5EB-48FE-B154-65C79B769D68'
const RELAY_PORT = 4016
const sleep = ms => new Promise(r => setTimeout(r, ms))
const children = []
const servers = []
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const events = []           // everything the phone reported
const waiters = new Map()   // stage -> resolvers
const released = new Set()  // gates that are open
const gateWaiters = new Map()
const emit = e => { events.push(e); for (const w of waiters.get(e.stage) ?? []) w(e); waiters.delete(e.stage) }
const nextEvent = (stage, ms = 120_000) => new Promise((resolveEvent, reject) => {
  const hit = events.find(e => e.stage === stage && !e.seen)
  if (hit) { hit.seen = true; return resolveEvent(hit) }
  const t = setTimeout(() => reject(new Error('timed out waiting for the phone to report ' + stage + '. Last events: ' + JSON.stringify(events.slice(-3)).slice(0, 700))), ms)
  waiters.set(stage, [...(waiters.get(stage) ?? []), e => { clearTimeout(t); e.seen = true; resolveEvent(e) }])
})
const release = name => { released.add(name); for (const r of gateWaiters.get(name) ?? []) r(); gateWaiters.delete(name) }

// Asynchronous and time-limited: a stuck screenshot must not freeze the server the phone reports to.
function shotSimulator(name) {
  const file = join(out, name + '.png')
  return new Promise(resolveShot => {
    const child = spawn('xcrun', ['simctl', 'io', UDID, 'screenshot', file], { stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill(); log('screenshot', name, 'timed out'); resolveShot() }, 120_000)
    child.on('exit', () => { clearTimeout(timer); resolveShot() })
  })
}

const ctl = createServer(async (req, res) => {
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  if (req.method === 'OPTIONS') { res.writeHead(204, headers).end(); return }
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/event') {
    let body = ''
    for await (const chunk of req) body += chunk
    const e = JSON.parse(body)
    emit(e)
    if (e.stage === 'audit') log('audit', e.name, 'small:', e.small.length, 'clipped:', e.clipped.length, 'overflow:', e.pageOverflow)
    else if (e.stage !== 'phrase') log('phone:', e.stage, JSON.stringify({ ...e, stage: undefined }).slice(0, 300))
    res.writeHead(200, headers).end('ok'); return
  }
  if (url.pathname.startsWith('/shot/')) {
    await sleep(1200) // let the page settle before the picture
    await shotSimulator(url.pathname.slice(6))
    res.writeHead(200, headers).end('ok'); return
  }
  if (url.pathname.startsWith('/gate/')) {
    const name = url.pathname.slice(6)
    if (!released.has(name)) await new Promise(r => gateWaiters.set(name, [...(gateWaiters.get(name) ?? []), r]))
    res.writeHead(200, headers).end('go'); return
  }
  res.writeHead(404, headers).end()
}).listen(0, '127.0.0.1')
servers.push(ctl)
await new Promise(r => ctl.once('listening', r))
const ctlPort = ctl.address().port

function findWebKit() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse() : []
  for (const d of dirs) if (existsSync(join(cache, d, 'pw_run.sh'))) return join(cache, d, 'pw_run.sh')
}

let desktop
let failed = true
try {
  const state = spawnSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }).stdout
  if (!state.includes(UDID)) throw new Error('Boot the simulator first: xcrun simctl boot ' + UDID)
  const dist = join(work, 'dist')
  const build = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--outDir', dist], { cwd: root, encoding: 'utf8' })
  if (build.status !== 0) throw new Error('build failed:\n' + build.stdout + build.stderr)

  const relay = spawn(join(root, 'node_modules/.bin/evolu-relay'), [], { cwd: work, env: { ...process.env, PORT: String(RELAY_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(relay)
  let relayLog = ''
  relay.stdout.on('data', d => (relayLog += d)); relay.stderr.on('data', d => (relayLog += d))
  for (let i = 0; i < 100 && !relayLog.includes(`Started on port ${RELAY_PORT}`); i++) await sleep(100)
  if (!relayLog.includes(`Started on port ${RELAY_PORT}`)) throw new Error('relay did not start: ' + relayLog)
  const relayUrl = `ws://127.0.0.1:${RELAY_PORT}/`

  // The phone gets a copy with the driver added; the desktop gets the plain build.
  const phoneDist = join(work, 'dist-phone')
  cpSync(dist, phoneDist, { recursive: true })
  // The page has a content security policy that forbids inline scripts, so the driver is two same-origin files, also
  // added to the service worker's file list so the offline phase still has them.
  writeFileSync(join(phoneDist, 'selftest-config.js'), `window.__ST_LOG=${JSON.stringify('http://127.0.0.1:' + ctlPort)};window.__ST_RELAY=${JSON.stringify(relayUrl)};`)
  cpSync(join(root, 'scripts/ios-sim/selftest.js'), join(phoneDist, 'selftest.js'))
  const html = readFileSync(join(phoneDist, 'index.html'), 'utf8')
  writeFileSync(join(phoneDist, 'index.html'), html.replace('<head>', '<head><script src="./selftest-config.js"></script><script src="./selftest.js"></script>').replace("connect-src 'self'", `connect-src 'self' http://127.0.0.1:${ctlPort}`))
  const worker = readFileSync(join(phoneDist, 'sw.js'), 'utf8')
  if (!worker.includes('const FILES = [')) throw new Error('could not find the file list in sw.js')
  writeFileSync(join(phoneDist, 'sw.js'), worker.replace('const FILES = [', 'const FILES = ["selftest-config.js","selftest.js",'))
  const phoneSite = await serveStatic(phoneDist)
  const desktopSite = await serveStatic(dist)
  servers.push(phoneSite.server, desktopSite.server)

  spawnSync('xcrun', ['simctl', 'terminate', UDID, 'com.apple.mobilesafari'])
  await sleep(1500)
  spawnSync('xcrun', ['simctl', 'launch', UDID, 'com.apple.mobilesafari']) // openurl alone can fail to start a stopped Safari
  await sleep(4000)
  const address = `http://localhost:${phoneSite.port}/goal-tracker/#selftest`
  log('opening', address, 'in the simulator')
  const open = spawnSync('xcrun', ['simctl', 'openurl', UDID, address], { encoding: 'utf8' })
  if (open.status !== 0) throw new Error('openurl failed: ' + open.stderr)

  const env = await nextEvent('env', 90_000)
  writeFileSync(join(out, 'env.json'), JSON.stringify(env, null, 2))
  const phrase = (await nextEvent('phrase', 90_000)).phrase
  await nextEvent('ready-pair', 1_500_000)

  log('pairing a desktop WebKit device through the relay')
  desktop = await webkit.launchPersistentContext(join(work, 'desktop-profile'), { executablePath: findWebKit() })
  const page = await desktop.newPage()
  await page.goto(desktopSite.url)
  await page.getByRole('button', { name: /Add this device/ }).click()
  await page.getByLabel('Recovery phrase').fill(phrase)
  await page.getByLabel('Relay address').fill(relayUrl)
  await page.getByRole('button', { name: 'Add this device' }).click()
  await page.getByTestId('counts').filter({ hasText: '2 goals · 8 runs' }).waitFor({ timeout: 90_000 })
  log('desktop received the phone\'s data (2 goals, 8 runs)')
  await page.getByRole('button', { name: 'Goals', exact: true }).click()
  await page.getByRole('button', { name: 'New goal' }).click()
  await page.getByLabel('Name').fill('From desktop')
  await page.getByLabel('Counting from').fill('2026-12-01')
  await page.getByRole('button', { name: 'Create goal' }).click()
  await page.locator('button.row').filter({ hasText: 'From desktop' }).waitFor()
  release('pair-done')

  await nextEvent('phone-wrote', 600_000)
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByTestId('counts').filter({ hasText: '4 goals ·' }).waitFor({ timeout: 90_000 })
  log('desktop received the goal made on the phone')
  release('desktop-verified')

  const ready = await nextEvent('ready-offline', 600_000)
  log('phone page controlled by the service worker:', ready.controlled)
  phoneSite.server.closeAllConnections()
  await new Promise(r => phoneSite.server.close(r))
  release('server-down')
  const offline = await nextEvent('offline-ok', 300_000)
  log('phone opened offline; controlled by service worker:', offline.controlled, '; server reachable from the phone:', offline.serverReachable)
  if (offline.serverReachable) throw new Error('the server was supposed to be down during the offline check')
  if (!offline.controlled) throw new Error('the offline page was not served by the service worker')
  await serveStatic(phoneDist, '/goal-tracker/', phoneSite.port, phoneSite)
  release('server-up')
  await nextEvent('done', 30_000)

  // Force-quit Safari and open the app again: the stored data must survive a killed process.
  spawnSync('xcrun', ['simctl', 'terminate', UDID, 'com.apple.mobilesafari'])
  await sleep(1500)
  spawnSync('xcrun', ['simctl', 'openurl', UDID, address])
  const relaunched = await nextEvent('relaunch-ok', 90_000)
  log('after force-quitting Safari the data is still there; controlled by service worker:', relaunched.controlled)

  const errors = events.filter(e => e.stage === 'pageerror')
  const fail = events.find(e => e.stage === 'fail')
  if (fail) throw new Error('phone reported: ' + fail.message + ' | ' + fail.page)
  writeFileSync(join(out, 'events.json'), JSON.stringify(events.filter(e => e.stage !== 'phrase'), null, 1))
  const csp = events.filter(e => e.stage === 'csp')
  if (csp.length) throw new Error('content security policy violations on the phone: ' + JSON.stringify(csp))
  if (errors.length) throw new Error('page errors on the phone: ' + JSON.stringify(errors))
  failed = false
  log('ALL STAGES PASSED. Screenshots and events in', out)
} catch (error) {
  const fail = events.find(e => e.stage === 'fail')
  console.error('FAILED:', error.message, fail ? '\nphone said: ' + fail.message + ' | ' + fail.page : '')
  writeFileSync(join(out, 'events.json'), JSON.stringify(events.filter(e => e.stage !== 'phrase'), null, 1))
  await shotSimulator('failure')
} finally {
  await desktop?.close().catch(() => {})
  for (const s of servers) { try { s.closeAllConnections?.(); s.close() } catch {} }
  for (const c of children) c.kill()
  spawnSync('xcrun', ['simctl', 'terminate', UDID, 'com.apple.mobilesafari'])
  rmSync(work, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}
