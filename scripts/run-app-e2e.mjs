#!/usr/bin/env node
// End-to-end tests of the built app in WebKit. Builds the app, serves it as plain static files under
// /goal-tracker/ (like GitHub Pages) on two ports (two origins = two separate devices), and starts a local relay.
// Stops only the processes and servers it started.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { webkit } from 'playwright-core'
import { serveStatic } from './lib/static-server.mjs'
import { createMemoryPair } from '../src/memory-store.ts'
import { createDomain } from '../src/domain.ts'
import { createIdFactory } from '../src/ids.ts'
import { exportSnapshot, serializeSnapshot } from '../src/backup/snapshot.ts'
import { mnemonicOf, newOwnerSecret } from '../src/evolu/secret.ts'
import { makeZip } from '../tests/running/zip-helper.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-app-'))
const dist = join(work, 'dist')
const RELAY_PORT = 4015
const children = []
const sleep = ms => new Promise(r => setTimeout(r, ms))

function findWebKit() {
  if (process.env.WEBKIT_EXECUTABLE) return process.env.WEBKIT_EXECUTABLE
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse() : []
  for (const d of dirs) if (existsSync(join(cache, d, 'pw_run.sh'))) return join(cache, d, 'pw_run.sh')
}

const results = []
async function test(name, fn) {
  const t0 = Date.now()
  if (process.env.E2E_VERBOSE) console.error('...', name)
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }) }
  catch (error) {
    let page = ''
    if (process.env.E2E_VERBOSE && globalThis.__debugPage) page = '\n      PAGE: ' + (await globalThis.__debugPage().catch(() => '?')).replace(/\s+/g, ' ').slice(0, 500)
    results.push({ name, ok: false, ms: Date.now() - t0, error: String(error?.stack ?? error).split('\n').slice(0, 4).join('\n      ') + page })
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message) }

/** One "device": its own origin (so its own storage), driven through a page. */
async function openDevice(site) {
  const context = await webkit.launchPersistentContext(join(work, 'profile-' + site.port), { executablePath: findWebKit(), acceptDownloads: true })
  const page = await context.newPage()
  // The built page carries a content security policy; any violation (a blocked script, worker, style or connection) is recorded.
  await page.addInitScript(() => {
    window.__csp = []
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
  })
  const errors = []
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  return { context, page, errors, site }
}
const heading = page => page.locator('h1').first().textContent()

// A snapshot with one goal in it, made the same way the app makes backups.
async function goalBackup() {
  const { a } = createMemoryPair()
  const domain = createDomain({ store: a, ids: createIdFactory(new Uint8Array(32).fill(3)), newId: () => 'fixturegoal1'.padEnd(21, '_') + 'A' })
  await domain.goals.create({ domain: 'running', title: 'Run 10k', metricKey: 'run.miles', direction: 'increase', target: 6.2, unit: 'mi', startDay: '2026-12-01' })
  return serializeSnapshot(await exportSnapshot(a, { now: () => new Date('2026-12-26T10:00:00Z') }))
}

const stamp = (t) => new Date(t).toISOString().replace('T', ' ').replace('.000Z', ' +0000')
const haeFile = (runs) => JSON.stringify({
  data: {
    workouts: runs.map(([id, day, miles]) => ({
      id, name: 'Indoor Run', start: `${day} 07:00:00 -0500`, end: `${day} 07:30:00 -0500`, duration: 1800,
      distance: { qty: miles, units: 'mi' }, isIndoor: true,
      heartRateData: Array.from({ length: 30 }, (_, i) => ({ date: stamp(Date.parse(`${day}T12:00:00Z`) + i * 60_000), Avg: 140 + (i % 5), units: 'count/min' })),
    })),
    metrics: [],
  },
})
const appleZip = () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z')
  const reading = (source, offset, bpm) => ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${source}" unit="count/min" startDate="${stamp(t0 + offset)}" endDate="${stamp(t0 + offset)}" value="${bpm}"/>\n`
  const hr = Array.from({ length: 121 }, (_, i) => reading('Watch workout sensor', i * 5000, 150 + (i % 4))).join('')
    + reading('Apple Watch', 660_000, 130)
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n${hr} <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="10" durationUnit="min" sourceName="Apple Watch" startDate="${stamp(t0)}" endDate="${stamp(t0 + 600_000)}">\n  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="1.2" unit="mi"/>\n </Workout>\n</HealthData>\n`
  return makeZip([{ name: 'apple_health_export/export.xml', data: xml }])
}

let failed = true
try {
  const build = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--outDir', dist], { cwd: root, encoding: 'utf8' })
  if (build.status !== 0) throw new Error('build failed:\n' + build.stdout + build.stderr)

  const relay = spawn(join(root, 'node_modules/.bin/evolu-relay'), [], { cwd: work, env: { ...process.env, PORT: String(RELAY_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(relay)
  let relayLog = ''
  relay.stdout.on('data', d => (relayLog += d)); relay.stderr.on('data', d => (relayLog += d))
  for (let i = 0; i < 100 && !relayLog.includes(`Started on port ${RELAY_PORT}`); i++) await sleep(100)
  assert(relayLog.includes(`Started on port ${RELAY_PORT}`), 'relay did not start')
  const relayUrl = `ws://127.0.0.1:${RELAY_PORT}/`

  const siteA = await serveStatic(dist)
  const siteB = await serveStatic(dist)
  const backupFile = join(work, 'with-goal.json')
  writeFileSync(backupFile, await goalBackup())

  let phrase = ''
  let ownerId = ''
  let a

  await test('a new device starts at the welcome screen and offers both ways in', async () => {
    a = await openDevice(siteA)
    globalThis.__debugPage = () => a.page.locator('main').innerText({ timeout: 2000 })
    await a.page.goto(siteA.url, { timeout: 20_000 })
    assert((await heading(a.page)) === 'Goal Tracker', 'welcome heading')
    assert(await a.page.getByRole('button', { name: 'Start new' }).isVisible(), 'start new button')
    assert(await a.page.getByRole('button', { name: /Add this device/ }).isVisible(), 'add device button')
  })

  await test('starting new shows 24 words and will not continue with wrong ones', async () => {
    await a.page.getByRole('button', { name: 'Start new' }).click()
    const words = await a.page.locator('[data-testid=phrase] li').allTextContents()
    assert(words.length === 24, `expected 24 words, saw ${words.length}`)
    phrase = words.join(' ')
    await a.page.getByRole('button', { name: 'I wrote them down' }).click()
    const labels = await a.page.locator('label').allTextContents()
    assert(labels.length === 3, 'three words are asked for')
    const inputs = a.page.locator('input')
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill('wrong')
    await a.page.getByRole('button', { name: 'Continue' }).click()
    assert(await a.page.getByRole('alert').isVisible(), 'error shown for wrong words')
    assert(await a.page.evaluate(() => localStorage.getItem('gt.secret')) === null, 'nothing saved yet')
  })

  await test('the right words open the app and the secret is saved', async () => {
    const labels = await a.page.locator('label').allTextContents()
    const inputs = a.page.locator('input')
    for (let i = 0; i < 3; i++) {
      const position = Number(labels[i].match(/Word (\d+)/)[1])
      await inputs.nth(i).fill(phrase.split(' ')[position - 1].toUpperCase())
    }
    await a.page.getByRole('button', { name: 'Continue' }).click()
    await a.page.getByTestId('counts').waitFor()
    assert((await a.page.getByTestId('counts').textContent()) === '0 goals · 0 runs', 'empty counts')
    assert(/^[0-9a-f]{64}$/.test(await a.page.evaluate(() => localStorage.getItem('gt.secret'))), 'secret saved')
  })

  await test('settings shows the owner id and the same recovery phrase, and hides it again', async () => {
    await a.page.getByRole('button', { name: 'Settings', exact: true }).click()
    ownerId = (await a.page.getByTestId('owner-id').textContent()).trim()
    assert(/^[A-Za-z0-9_-]{22}$/.test(ownerId), 'owner id shape: ' + ownerId)
    assert(await a.page.getByTestId('phrase').count() === 0, 'phrase hidden by default')
    await a.page.getByRole('button', { name: 'Show recovery phrase' }).click()
    const shown = (await a.page.locator('[data-testid=phrase] li').allTextContents()).join(' ')
    assert(shown === phrase, 'same phrase as at creation')
    await a.page.getByRole('button', { name: 'Hide' }).click()
    assert(await a.page.getByTestId('phrase').count() === 0, 'phrase hidden again')
  })

  await test('relaunching keeps the same owner and does not show the welcome screen again', async () => {
    await a.page.reload()
    await a.page.getByTestId('counts').waitFor()
    await a.page.getByRole('button', { name: 'Settings', exact: true }).click()
    assert((await a.page.getByTestId('owner-id').textContent()).trim() === ownerId, 'same owner after relaunch')
  })

  await test('restoring a backup file adds its goal to the home counts, and restoring twice adds nothing', async () => {
    await a.page.getByRole('button', { name: 'Settings', exact: true }).click()
    await a.page.locator('input[type=file]').setInputFiles(backupFile)
    await a.page.getByTestId('backup-message').filter({ hasText: /Restored [1-9]/ }).waitFor()
    await a.page.locator('input[type=file]').setInputFiles(backupFile)
    await a.page.getByTestId('backup-message').filter({ hasText: /Restored 0 items/ }).waitFor()
    await a.page.getByRole('button', { name: 'Today', exact: true }).click()
    await a.page.getByTestId('counts').filter({ hasText: '1 goal ·' }).waitFor()
  })

  await test('a backup downloads as a dated file that reads back as a snapshot', async () => {
    await a.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.getByRole('button', { name: 'Download backup' }).click()])
    assert(/^goal-tracker-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()), 'file name ' + download.suggestedFilename())
    const path = join(work, 'downloaded.json')
    await download.saveAs(path)
    const snap = JSON.parse(readFileSync(path, 'utf8'))
    assert(snap.format === 'goal-tracker-snapshot' && snap.tables.goal.length === 1, 'contains the goal')
    assert(snap.ownerId === ownerId, 'records whose data it is')
    // Its own backup restores without any question.
    await a.page.locator('input[type=file]').setInputFiles(path)
    await a.page.getByTestId('backup-message').filter({ hasText: /Restored 0 items/ }).waitFor()
    assert(await a.page.getByTestId('backup-other-owner').count() === 0, 'no warning for its own backup')
    // A backup of other data waits for a yes.
    const foreign = join(work, 'foreign.json')
    writeFileSync(foreign, JSON.stringify({ ...snap, ownerId: 'ZZZZZZZZZZZZZZZZZZZZZA' }))
    await a.page.locator('input[type=file]').setInputFiles(foreign)
    await a.page.getByTestId('backup-other-owner').waitFor()
    await a.page.getByRole('button', { name: 'Cancel' }).click()
    assert(await a.page.getByTestId('backup-other-owner').count() === 0, 'cancel closes the warning')
    await a.page.locator('input[type=file]').setInputFiles(foreign)
    await a.page.getByRole('button', { name: 'Restore anyway' }).click()
    await a.page.getByTestId('backup-message').filter({ hasText: /Restored 0 items/ }).waitFor()
  })

  await test('a bad relay address is explained; a good one is kept after reload', async () => {
    const input = a.page.getByLabel('Relay address')
    await input.fill('https://example.com')
    await a.page.getByRole('button', { name: 'Save and reconnect' }).click()
    assert((await a.page.getByRole('alert').textContent()).includes('relay address'), 'error text')
    await input.fill(relayUrl)
    await Promise.all([a.page.waitForEvent('load'), a.page.getByRole('button', { name: 'Save and reconnect' }).click()])
    await a.page.getByTestId('counts').waitFor()
    await a.page.getByText('Syncing while the app is open.').waitFor()
  })

  let b
  await test('adding a device: wrong and short phrases get clear errors', async () => {
    b = await openDevice(siteB)
    await b.page.goto(siteB.url)
    await b.page.getByRole('button', { name: /Add this device/ }).click()
    await b.page.getByLabel('Recovery phrase').fill('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
    await b.page.getByRole('button', { name: 'Add this device' }).click()
    assert((await b.page.getByRole('alert').textContent()).includes('should have 24'), 'twelve-word phrase refused')
    await b.page.getByLabel('Recovery phrase').fill('')
    await b.page.getByRole('button', { name: 'Add this device' }).click()
    assert((await b.page.getByRole('alert').textContent()).includes('Enter the recovery phrase'), 'empty phrase')
    assert(await b.page.evaluate(() => localStorage.getItem('gt.secret')) === null, 'nothing saved after errors')
  })

  await test('a second device added with the phrase receives the first device\'s goal through the relay', async () => {
    await b.page.getByLabel('Recovery phrase').fill(phrase.toUpperCase().split(' ').join('\n'))
    await b.page.getByLabel('Relay address').fill(relayUrl)
    await b.page.getByRole('button', { name: 'Add this device' }).click()
    await b.page.getByTestId('counts').filter({ hasText: '1 goal ·' }).waitFor({ timeout: 60_000 })
    await b.page.getByRole('button', { name: 'Settings', exact: true }).click()
    assert((await b.page.getByTestId('owner-id').textContent()).trim() === ownerId, 'same owner id on both devices')
  })

  // The way a person imports: open the Import sheet, optionally set the first day to read, choose the file. The sheet closes by itself.
  const importFile = async (page, file, since) => {
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    if (since !== undefined) await page.locator('input[name=since]').fill(since)
    await page.getByTestId('import-file').setInputFiles(file)
    await page.locator('dialog.sheet').waitFor({ state: 'detached' })
  }
  const tab = (page, name) => page.getByRole('button', { name, exact: true }).click()

  await test('runs: an empty list explains itself; importing a Health Auto Export file adds its runs, importing it again adds none', async () => {
    const file = join(work, 'hae.json')
    writeFileSync(file, haeFile([['w1', '2026-12-02', 3.1], ['w2', '2026-12-09', 3.4]]))
    await tab(a.page, 'Runs')
    await a.page.getByText('No runs yet').waitFor()
    await importFile(a.page, file)
    await a.page.getByTestId('import-message').filter({ hasText: 'Added 2 runs' }).waitFor({ timeout: 30_000 })
    assert((await a.page.locator('button.row').count()) === 2, 'two rows')
    assert((await a.page.locator('button.row').first().textContent()).includes('Wed, Dec 9'), 'newest first')
    await importFile(a.page, file)
    await a.page.getByTestId('import-message').filter({ hasText: 'Added 0 runs, updated 2' }).waitFor({ timeout: 30_000 })
    assert((await a.page.locator('button.row').count()) === 2, 'still two rows')
  })

  await test('runs: "only runs from" leaves out older runs of the file and says so', async () => {
    const file = join(work, 'hae.json')
    await importFile(a.page, file, '2026-12-05')
    await a.page.getByTestId('import-message').filter({ hasText: 'Added 0 runs, updated 1' }).filter({ hasText: 'Runs before Sat, Dec 5 were left out' }).waitFor({ timeout: 30_000 })
    await importFile(a.page, file, '')
    await a.page.getByTestId('import-message').filter({ hasText: 'updated 2' }).waitFor({ timeout: 30_000 })
  })

  await test('runs: an Apple Health zip is read off the main thread and adds its run', async () => {
    const file = join(work, 'export.zip')
    writeFileSync(file, appleZip())
    await importFile(a.page, file)
    await a.page.getByTestId('import-message').filter({ hasText: 'Added 1 run' }).waitFor({ timeout: 30_000 })
    // The message and the list are refreshed separately, so give the list a moment.
    await a.page.waitForFunction(() => document.querySelectorAll('button.row').length === 3, undefined, { timeout: 10_000 })
    assert((await a.page.locator('button.row').count()) === 3, 'three rows')
    await a.page.locator('button.row').filter({ hasText: 'Thu, Dec 10' }).click()
    await a.page.locator('svg.chart').waitFor()
    assert((await a.page.getByTestId('zones').locator('li').count()) === 5, 'workout samples are kept alongside recovery')
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  await test('runs: a file that is not a health export is explained and changes nothing', async () => {
    const file = join(work, 'notes.txt')
    writeFileSync(file, 'hello')
    await importFile(a.page, file)
    await a.page.getByRole('alert').filter({ hasText: 'not a Health Auto Export' }).waitFor()
    assert((await a.page.locator('button.row').count()) === 3, 'still three rows')
  })

  await test('runs: a run opens with its numbers and heart-rate chart, and treadmill details are kept', async () => {
    await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).click()
    assert((await a.page.getByTestId('run-hero').textContent()).includes('3.40'), 'distance shown')
    await a.page.locator('svg.chart path').first().waitFor()
    await a.page.getByLabel('Speed (mph)').fill('6.5')
    await a.page.getByLabel('Notes').fill('felt easy')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
    await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).click()
    assert((await a.page.getByLabel('Speed (mph)').inputValue()) === '6.5', 'speed kept')
    assert((await a.page.getByLabel('Notes').inputValue()) === 'felt easy', 'notes kept')
    await a.page.getByLabel('Speed (mph)').fill('99')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.getByRole('alert').filter({ hasText: 'mph' }).waitFor()
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  await test('runs: a run shows the time in each heart-rate zone as words as well as a bar', async () => {
    await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).click()
    const zones = a.page.getByTestId('zones')
    await zones.waitFor()
    assert((await zones.locator('li').count()) === 5, 'five zones listed')
    const zone2 = await zones.locator('li').nth(1).textContent()
    assert(/Zone 2 137–149 bpm.*\b(9\d|100)%/.test(zone2), `most time is in zone 2: ${zone2}`)
    assert((await zones.locator('.zonebar').getAttribute('aria-hidden')) === 'true', 'the bar is decoration; the list carries the facts')
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  await test('runs: a hand-logged run needs a time, then appears in the list marked as by hand', async () => {
    await a.page.getByRole('button', { name: 'Log a treadmill run by hand' }).click()
    await a.page.getByRole('button', { name: 'Save run' }).click()
    assert(await a.page.locator('input[name=minutes]:invalid').count() === 1, 'minutes required')
    await a.page.getByLabel('Minutes').fill('25')
    await a.page.getByLabel('Miles').fill('2.5')
    await a.page.getByRole('button', { name: 'Save run' }).click()
    await a.page.locator('button.row').filter({ hasText: 'by hand' }).waitFor()
  })

  await test('runs: a too-short steady window says why it gave no numbers, instead of silently showing nothing', async () => {
    const dec9 = a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).filter({ hasNotText: 'by hand' })
    await dec9.click()
    await a.page.getByLabel('Incline (%)').fill('1')
    await a.page.getByLabel('Steady from (min)').fill('1')
    await a.page.getByLabel('Steady to (min)').fill('3')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.getByTestId('steady-note').filter({ hasText: 'at least 10 minutes' }).waitFor()
    await a.page.getByLabel('Incline (%)').fill('')
    await a.page.getByLabel('Steady from (min)').fill('')
    await a.page.getByLabel('Steady to (min)').fill('')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.getByTestId('steady-note').waitFor({ state: 'detached' })
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  await test('runs: the fill button proposes a steady window that works', async () => {
    await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).filter({ hasNotText: 'by hand' }).click()
    await a.page.getByLabel('Incline (%)').fill('1')
    await a.page.getByRole('button', { name: /Fill the steady window \(5–29 min\)/ }).click()
    assert((await a.page.getByLabel('Steady from (min)').inputValue()) === '5', 'from filled')
    assert((await a.page.getByLabel('Steady to (min)').inputValue()) === '29', 'to filled')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.locator('dl.facts').filter({ hasText: 'drift' }).waitFor()
    await a.page.getByLabel('Incline (%)').fill('')
    await a.page.getByLabel('Steady from (min)').fill('')
    await a.page.getByLabel('Steady to (min)').fill('')
    await a.page.getByRole('button', { name: 'Save details' }).click()
    await a.page.locator('dl.facts').filter({ hasText: 'drift' }).waitFor({ state: 'detached' })
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  await test('runs: a hand log can be merged into the imported run of the same day, from either side', async () => {
    const logFor = async (day, notes, miles = '') => {
      await a.page.getByRole('button', { name: 'Log a treadmill run by hand' }).click()
      await a.page.locator('input[name=day]').fill(day)
      await a.page.getByLabel('Minutes').fill('30')
      if (miles) await a.page.getByLabel('Miles').fill(miles)
      await a.page.getByLabel('Notes').fill(notes)
      await a.page.getByRole('button', { name: 'Save run' }).click()
      await a.page.locator('button.row').filter({ hasText: 'by hand' }).filter({ hasText: 'Dec 9' }).waitFor()
    }
    const dec9 = a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).filter({ hasNotText: 'by hand' })
    const dec9Log = a.page.locator('button.row').filter({ hasText: 'Wed, Dec 9' }).filter({ hasText: 'by hand' })
    // From the imported run's side: its page offers the log, and merging brings the log's notes in.
    await logFor('2026-12-09', 'belt was slow', '3.4')
    await dec9.click()
    await a.page.getByRole('button', { name: /Merge hand log of Wed, Dec 9/ }).click()
    await a.page.getByRole('button', { name: /Merge hand log/ }).waitFor({ state: 'detached' })
    const notes = await a.page.getByLabel('Notes').inputValue()
    assert(notes.includes('felt easy') && notes.includes('belt was slow'), `both notes kept: ${notes}`)
    assert((await a.page.getByLabel('Distance override (mi)').inputValue()) === '3.4', 'the distance typed on the log is kept as the override')
    await a.page.getByRole('button', { name: 'Back to Runs' }).click()
    assert((await dec9Log.count()) === 0, 'the hand log is gone after merging')
    // From the hand log's side.
    await logFor('2026-12-09', 'second log')
    await dec9Log.click()
    await a.page.getByRole('button', { name: /Merge into Wed, Dec 9/ }).click()
    await a.page.locator('button.row').first().waitFor()
    assert((await dec9Log.count()) === 0, 'the hand log is gone after merging into the run')
    assert((await a.page.locator('button.row').filter({ hasText: 'by hand' }).count()) === 1, 'the earlier hand log of another day is untouched')
  })

  await test('runs: removing a run needs a confirmation and the run stays gone after importing its file again', async () => {
    await a.page.locator('button.row').filter({ hasText: 'by hand' }).click()
    await a.page.getByRole('button', { name: 'Remove this run…' }).click()
    await a.page.getByRole('button', { name: 'Remove run', exact: true }).click()
    await a.page.locator('button.row').first().waitFor()
    assert((await a.page.locator('button.row').filter({ hasText: 'by hand' }).count()) === 0, 'hand log gone')
    await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 2' }).click()
    await a.page.getByRole('button', { name: 'Remove this run…' }).click()
    await a.page.getByRole('button', { name: 'Remove run', exact: true }).click()
    const file = join(work, 'hae.json')
    await importFile(a.page, file)
    await a.page.getByTestId('import-message').filter({ hasText: 'stayed removed' }).waitFor({ timeout: 30_000 })
    assert((await a.page.locator('button.row').filter({ hasText: 'Wed, Dec 2' }).count()) === 0, 'removed run did not come back')
  })

  await test('goals: creating a goal checks its fields, shows progress from the imported runs, and can be finished', async () => {
    await tab(a.page, 'Goals')
    await a.page.getByRole('button', { name: 'New goal' }).click()
    await a.page.getByLabel('Name').fill('Run 5 miles')
    await a.page.getByLabel(/^Target/).fill('five')
    await a.page.getByRole('button', { name: 'Create goal' }).click()
    await a.page.getByRole('alert').filter({ hasText: 'target' }).waitFor()
    await a.page.getByLabel(/^Target/).fill('5')
    await a.page.getByLabel('Counting from').fill('2026-12-01')
    await a.page.getByRole('button', { name: 'Create goal' }).click()
    await a.page.locator('button.row').filter({ hasText: 'Run 5 miles' }).waitFor()
    await a.page.locator('button.row').filter({ hasText: 'Run 5 miles' }).click()
    await a.page.getByTestId('goal-text').filter({ hasText: 'Best 3.40 mi · 1.60 mi to go' }).waitFor()
    await a.page.locator('svg.chart').waitFor()
    await a.page.getByRole('button', { name: 'Mark as done' }).click()
    await a.page.getByRole('button', { name: 'Reopen' }).waitFor()
  })

  await test('plan: starting it lists the sessions; a session can be ticked and linked to a run, and the second device sees it', async () => {
    await tab(a.page, 'Plan')
    await a.page.getByLabel('Start date').fill('2026-12-07')
    await a.page.getByRole('button', { name: 'Start the plan' }).dblclick()
    await a.page.getByText('week 3 of 8').or(a.page.getByText(/week \d of 8/)).first().waitFor()
    await a.page.locator('.session-card input[type=checkbox]').first().check()
    await a.page.locator('.session-open').first().click()
    await a.page.getByRole('button', { name: /link a run to/i }).first().click()
    await a.page.getByText(/Linked run:/).first().waitFor()
    await a.page.keyboard.press('Escape')
    await a.page.locator('dialog.sheet').waitFor({ state: 'detached' })
    // The double tap on Start the plan made one plan, not two.
    await tab(a.page, 'Goals')
    await a.page.locator('button.row').filter({ hasText: 'Eight-week' }).first().waitFor()
    assert(await a.page.locator('button.row').filter({ hasText: 'Eight-week' }).count() === 1, 'one plan goal after a double tap')
    await tab(a.page, 'Plan')
    await b.page.reload()
    await tab(b.page, 'Plan')
    await b.page.getByText(/Linked run:/).first().waitFor({ timeout: 60_000 })
    assert(await b.page.locator('.session-card input[type=checkbox]:checked').count() >= 1, 'tick arrived on the second device')
  })

  await test('settings: running settings are validated and kept', async () => {
    await tab(a.page, 'Settings')
    await a.page.getByLabel('Max heart rate').fill('90')
    await a.page.getByRole('button', { name: 'Save running settings' }).click()
    await a.page.getByRole('alert').filter({ hasText: 'Max heart rate' }).waitFor()
    await a.page.getByLabel('Max heart rate').fill('185')
    await a.page.getByRole('button', { name: 'Save running settings' }).click()
    await a.page.getByTestId('toast').filter({ hasText: 'Saved' }).waitFor()
    await a.page.reload()
    await tab(a.page, 'Settings')
    assert((await a.page.getByLabel('Max heart rate').inputValue()) === '185', 'kept after reload')
  })

  await test('settings: your own zone cut-offs need all four, are kept, and can be cleared back to automatic', async () => {
    const save = () => a.page.getByRole('button', { name: 'Save running settings' }).click()
    const field = n => a.page.getByLabel(`Zone ${n} starts at (bpm)`)
    assert((await field(2).getAttribute('placeholder')) === '135', 'automatic cut-off shown in grey')
    await field(2).fill('125')
    await save()
    await a.page.getByRole('alert').filter({ hasText: 'all four' }).waitFor()
    await field(3).fill('145'); await field(4).fill('160'); await field(5).fill('150')
    await save()
    await a.page.getByRole('alert').filter({ hasText: 'cut-offs' }).filter({ hasText: 'higher' }).waitFor()
    await field(5).fill('175')
    await save()
    await a.page.getByTestId('toast').filter({ hasText: 'Saved' }).waitFor()
    await a.page.reload()
    await tab(a.page, 'Settings')
    assert((await field(4).inputValue()) === '160' && (await field(5).inputValue()) === '175', 'kept after reload')
    for (const n of [2, 3, 4, 5]) await field(n).fill('')
    await save()
    await a.page.getByTestId('toast').filter({ hasText: 'Saved' }).waitFor()
    await a.page.reload()
    await tab(a.page, 'Settings')
    assert((await field(3).inputValue()) === '', 'back to automatic after reload')
  })

  await test('the app opens offline after the first visit', async () => {
    const sw = await a.page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(r => 'active:' + !!r.active), new Promise(r => setTimeout(() => r('timeout'), 15000))]))
    assert(sw === 'active:true', 'service worker ready: ' + sw)
    await a.page.reload() // the worker controls the page from the next load on
    await a.page.getByTestId('counts').waitFor()
    // Offline for real: the server goes away, so only the worker's cache can answer.
    siteA.server.closeAllConnections()
    await new Promise(resolve => siteA.server.close(resolve))
    try {
      await a.page.reload()
      await a.page.getByTestId('counts').filter({ hasText: '2 goals ·' }).waitFor()
    } finally {
      await serveStatic(dist, '/goal-tracker/', siteA.port, siteA)
    }
  })

  await test('a slow or failing connection opens the saved copy instead of an error page', async () => {
    for (const mode of ['503', 'hang']) {
      siteA.pages = mode
      try {
        const started = Date.now(), asked = siteA.requests.length
        // Mark the old document, so "the app is showing" cannot be satisfied by the page that is being left.
        await a.page.evaluate(() => { window.__oldDocument = true })
        await a.page.reload()
        await a.page.waitForFunction(() => window.__oldDocument === undefined, null, { timeout: 20_000 })
        await a.page.getByTestId('counts').waitFor({ timeout: 20_000 })
        assert(siteA.requests.length > asked, 'the worker really asked the server with pages ' + mode)
        assert(Date.now() - started < 15_000, 'opened promptly with pages ' + mode)
        if (mode === 'hang') assert(Date.now() - started >= 2_500, 'waited for the server before giving up')
      } finally { siteA.pages = 'ok' }
    }
  })

  await test('a damaged stored key is reported and the phrase restores it without losing data', async () => {
    await a.page.evaluate(() => localStorage.setItem('gt.secret', 'zz'))
    await a.page.reload()
    assert((await heading(a.page)) === 'This device lost its key', 'damaged screen')
    // A phrase for other data is questioned, and nothing is saved until the person insists.
    await a.page.getByLabel('Recovery phrase').fill(mnemonicOf(newOwnerSecret()))
    await a.page.getByRole('button', { name: 'Restore' }).click()
    await a.page.getByTestId('other-owner').waitFor()
    assert(await a.page.evaluate(() => localStorage.getItem('gt.secret')) === 'zz', 'nothing saved before confirming')
    await a.page.getByLabel('Recovery phrase').fill(phrase)
    assert(await a.page.getByTestId('other-owner').count() === 0, 'warning clears when the phrase changes')
    await a.page.getByRole('button', { name: 'Restore' }).click()
    await a.page.getByTestId('counts').filter({ hasText: '2 goals ·' }).waitFor()
  })

  await test('deleting this device\'s data needs confirmation, signs the device out, and leaves the other device alone', async () => {
    await a.page.getByRole('button', { name: 'Settings', exact: true }).click()
    await a.page.getByRole('button', { name: /Delete data on this device…/ }).click()
    const confirm = a.page.getByRole('button', { name: 'Delete everything on this device' })
    assert(await confirm.isDisabled(), 'disabled until confirmed')
    await a.page.getByLabel('Type delete to confirm').fill('delete')
    await Promise.all([a.page.waitForEvent('load'), confirm.click()])
    await a.page.getByRole('button', { name: 'Start new' }).waitFor()
    assert(await a.page.evaluate(() => localStorage.getItem('gt.secret')) === null, 'secret forgotten')
    await b.page.reload()
    await b.page.getByTestId('counts').filter({ hasText: '2 goals ·' }).waitFor()
    // The data is really gone from the browser: the same phrase with no relay finds nothing.
    await a.page.getByRole('button', { name: 'Add this device to my data' }).click()
    await a.page.getByLabel('Recovery phrase').fill(phrase)
    await a.page.getByLabel('Relay address').fill('')
    await a.page.getByRole('button', { name: 'Add this device' }).click()
    await a.page.getByTestId('counts').filter({ hasText: '0 goals · 0 runs' }).waitFor()
  })

  await test('a double tap on Create goal or Save run saves once', async () => {
    await tab(b.page, 'Goals')
    await b.page.getByRole('button', { name: 'New goal' }).click()
    await b.page.getByLabel('Name').fill('Dup check')
    await b.page.getByLabel('Counting from').fill('2026-12-01')
    await b.page.getByRole('button', { name: 'Create goal' }).dblclick()
    await b.page.locator('button.row').filter({ hasText: 'Dup check' }).first().waitFor()
    await b.page.waitForTimeout(500)
    assert(await b.page.locator('button.row').filter({ hasText: 'Dup check' }).count() === 1, 'one goal after a double tap')
    await tab(b.page, 'Runs')
    const before = await b.page.locator('button.row').filter({ hasText: 'by hand' }).count()
    await b.page.getByRole('button', { name: 'Log a treadmill run by hand' }).click()
    await b.page.getByLabel('Minutes').fill('20')
    await b.page.getByRole('button', { name: 'Save run' }).dblclick()
    await b.page.locator('button.row').filter({ hasText: 'by hand' }).first().waitFor()
    await b.page.waitForTimeout(500)
    assert(await b.page.locator('button.row').filter({ hasText: 'by hand' }).count() === before + 1, 'one run after a double tap')
  })

  await test('two tabs of the same device both open, and a goal made in one shows up in the other without reloading', async () => {
    const second = await b.context.newPage()
    second.on('pageerror', e => b.errors.push('second tab: ' + String(e).slice(0, 300)))
    await second.goto(siteB.url)
    await second.getByTestId('counts').waitFor({ timeout: 30_000 })
    await tab(second, 'Goals')
    await second.getByRole('button', { name: 'New goal' }).click()
    await second.getByLabel('Name').fill('Made in tab two')
    await second.getByLabel('Counting from').fill('2026-12-01')
    await second.getByRole('button', { name: 'Create goal' }).click()
    await second.locator('button.row').filter({ hasText: 'Made in tab two' }).waitFor()
    await b.page.bringToFront()
    await tab(b.page, 'Goals')
    await b.page.locator('button.row').filter({ hasText: 'Made in tab two' }).waitFor({ timeout: 30_000 })
    await second.close()
  })

  if (process.env.E2E_PERF) {
    const dev = process.env.E2E_PERF === 'a' ? a : b
    await test('perf: importing 1500 runs with screens listening finishes in reasonable time', async () => {
      // device a was deleted and re-added above; use device b, which is signed in with a Runs screen open.
      await dev.page.getByRole('button', { name: 'Runs', exact: true }).click()
      const days = Array.from({ length: 1500 }, (_, i) => new Date(Date.UTC(2022, 0, 1) + i * 86_400_000).toISOString().slice(0, 10))
      const file = join(work, 'big.json')
      writeFileSync(file, haeFile(days.map((day, i) => ['perf' + i, day, 3 + (i % 5) / 10])))
      const started = Date.now()
      await importFile(dev.page, file)
      await dev.page.getByTestId('import-message').filter({ hasText: 'Added 1500 runs' }).waitFor({ timeout: 280_000 })
      console.log('import of 1500 runs took ' + ((Date.now() - started) / 1000).toFixed(1) + ' s')
      const again = Date.now()
      await importFile(dev.page, file)
      await dev.page.getByTestId('import-message').filter({ hasText: 'Added 0 runs' }).waitFor({ timeout: 280_000 })
      console.log('importing the same file again took ' + ((Date.now() - again) / 1000).toFixed(1) + ' s')
      const opened = Date.now()
      await dev.page.reload()
      await dev.page.getByTestId('counts').filter({ hasText: / 1[5-9]\d\d runs| \d{4,} runs/ }).waitFor({ timeout: 120_000 })
      console.log('reopening with 1500+ runs: Today ready after ' + ((Date.now() - opened) / 1000).toFixed(1) + ' s')
      const listed = Date.now()
      await dev.page.getByRole('button', { name: 'Runs', exact: true }).click()
      await dev.page.locator('button.row').first().waitFor({ timeout: 120_000 })
      console.log('Runs list with 1500+ runs shown after ' + ((Date.now() - listed) / 1000).toFixed(1) + ' s, rows: ' + await dev.page.locator('button.row').count())
    })
  }

  await test('returning to the app finds an update and applies it only when requested', async () => {
    const workerPath = join(dist, 'sw.js')
    const indexPath = join(dist, 'index.html')
    const worker = readFileSync(workerPath, 'utf8')
    const index = readFileSync(indexPath, 'utf8')
    const revised = worker.replace(/(const CACHE = CACHE_PREFIX \+ '[a-f0-9]+)'/, "$1-test'")
    assert(revised !== worker, 'fixture changes the service worker precache version')
    const second = await b.context.newPage()
    try {
      await second.goto(siteB.url)
      await second.getByTestId('counts').waitFor()
      await second.evaluate(() => { window.__sameDocument = true })
      await b.page.bringToFront()
      await b.page.waitForFunction(() => !!navigator.serviceWorker.controller)
      await b.page.evaluate(() => { window.__sameDocument = true })
      assert(await b.page.getByRole('button', { name: 'Update now' }).count() === 0, 'no update on the current version')

      writeFileSync(indexPath, index.replace('<title>Goal Tracker</title>', '<title>Goal Tracker updated</title>'))
      writeFileSync(workerPath, revised)
      await b.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const update = b.page.getByRole('button', { name: 'Update now' })
      await update.waitFor({ timeout: 15_000 })
      assert(await b.page.evaluate(() => window.__sameDocument === true), 'the new worker waits while the user is working')

      // The new shell was cached at install, so applying also works if the host goes down now.
      siteB.pages = '503'
      await update.click()
      await b.page.waitForFunction(() => document.title === 'Goal Tracker updated', null, { timeout: 20_000 })
      await b.page.getByTestId('counts').waitFor()
      assert(await b.page.evaluate(() => window.__sameDocument === undefined), 'Update now reloads the requesting document')
      assert(await second.evaluate(() => window.__sameDocument === true), 'other tabs keep their open document')
    } finally {
      siteB.pages = 'ok'
      writeFileSync(workerPath, worker)
      writeFileSync(indexPath, index)
      await second.close()
    }
  })

  for (const device of [a, b]) {
    await test('no content security policy violations on a device', async () => {
      const seen = await device.page.evaluate(() => window.__csp)
      assert(seen.length === 0, 'blocked: ' + seen.join(' | '))
    })
    await test('no page errors on a device', async () => {
      assert(device.errors.length === 0, device.errors.join(' | '))
    })
  }
  await a.context.close(); await b.context.close()
  siteA.server.close(); siteB.server.close()

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms}ms)${r.error ? `\n      ${r.error}` : ''}`)
  const bad = results.filter(r => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} passed`)
  failed = bad.length > 0
} catch (error) {
  console.error(error)
} finally {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM')
  rmSync(work, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
