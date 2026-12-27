#!/usr/bin/env node
// Walks the built app at iPhone size and saves a screenshot of each screen, for looking at the layout.
// Usage: node scripts/screenshots.mjs <output folder>
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { webkit } from 'playwright-core'
import { serveStatic } from './lib/static-server.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(process.argv[2] ?? join(tmpdir(), 'goal-tracker-shots'))
mkdirSync(out, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-shots-'))
const build = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--outDir', join(work, 'dist')], { cwd: root, encoding: 'utf8' })
if (build.status !== 0) throw new Error(build.stderr)
const site = await serveStatic(join(work, 'dist'))
const cache = join(homedir(), 'Library/Caches/ms-playwright')
const dir = readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse().find(d => existsSync(join(cache, d, 'pw_run.sh')))
const context = await webkit.launchPersistentContext(join(work, 'profile'), {
  executablePath: join(cache, dir, 'pw_run.sh'), viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: process.env.DARK ? 'dark' : 'light',
})
const page = await context.newPage()
const shot = async name => { await page.waitForTimeout(Number(process.env.WAIT ?? 250)); await page.screenshot({ path: join(out, name + '.png'), fullPage: !!process.env.FULL }) }
try {
  await page.goto(site.url)
  await shot('01-welcome')
  await page.getByRole('button', { name: 'Start new' }).click()
  await shot('02-phrase')
  const phrase = (await page.locator('[data-testid=phrase] li').allTextContents()).join(' ')
  await page.getByRole('button', { name: 'I wrote them down' }).click()
  await shot('03-confirm')
  const labels = await page.locator('label').allTextContents()
  for (let i = 0; i < 3; i++) await page.locator('input').nth(i).fill(phrase.split(' ')[Number(labels[i].match(/Word (\d+)/)[1]) - 1])
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByTestId('counts').waitFor()
  await shot('04-home-empty')
  // Some runs, a goal and the plan, so the other screens have something to show.
  const stamp = t => new Date(t).toISOString().replace('T', ' ').replace('.000Z', ' +0000')
  const days = ['2026-12-02', '2026-12-05', '2026-12-09', '2026-12-12', '2026-12-16', '2026-12-19', '2026-12-23']
  const file = join(work, 'runs.json')
  writeFileSync(file, JSON.stringify({ data: { metrics: [], workouts: days.map((day, i) => ({
    id: 'w' + i, name: 'Indoor Run', start: `${day} 07:00:00 -0500`, end: `${day} 07:${30 + i}:00 -0500`, duration: (30 + i) * 60,
    distance: { qty: 3 + i * 0.35, units: 'mi' }, isIndoor: true,
    heartRateData: Array.from({ length: 30 + i }, (_, k) => ({ date: stamp(Date.parse(`${day}T12:00:00Z`) + k * 60_000), Avg: 128 + Math.round(20 * Math.sin(k / 4)) + i, units: 'count/min' })),
  })) } }))
  await page.getByRole('button', { name: 'Runs', exact: true }).click()
  await shot('05-runs-empty')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByTestId('import-file').setInputFiles(file)
  await page.getByTestId('import-message').filter({ hasText: 'Added 7 runs' }).waitFor({ timeout: 30_000 })
  await shot('06-runs')
  await page.locator('button.row').first().click()
  await page.locator('svg.chart').waitFor()
  await shot('07-run-detail')
  await page.getByRole('button', { name: 'Goals', exact: true }).click()
  await page.getByRole('button', { name: 'New goal' }).click()
  await shot('08-new-goal')
  await page.getByLabel('Name').fill('Run 5 miles')
  await page.getByLabel(/^Target/).fill('5')
  await page.getByLabel('Counting from').fill('2026-12-01')
  await page.getByRole('button', { name: 'Create goal' }).click()
  await page.locator('button.row').filter({ hasText: 'Run 5 miles' }).waitFor()
  await shot('09-goals')
  await page.locator('button.row').filter({ hasText: 'Run 5 miles' }).click()
  await page.locator('svg.chart').waitFor()
  await shot('10-goal-detail')
  await page.getByRole('button', { name: 'Plan', exact: true }).click()
  await shot('11-plan-empty')
  await page.getByLabel('Start date').fill('2026-12-07')
  await page.getByRole('button', { name: 'Start the plan' }).click()
  await page.getByText(/week \d of 8/).first().waitFor()
  await shot('12-plan')
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await shot('13-home')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await shot('14-settings')
  if (process.env.MIDVT) {
    // Slow every page transition right down and photograph the middle of it, to see what is on screen while it runs.
    await page.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 8s !important; }'); document.adoptedStyleSheets.push(sheet) })
    await page.getByRole('button', { name: 'Today', exact: true }).click()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(out, 'vt-mid-tab.png') })
    await page.waitForTimeout(9000)
    await page.getByRole('button', { name: 'Runs', exact: true }).click()
    await page.waitForTimeout(9000)
    await page.locator('button.row').first().click()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(out, 'vt-mid-push.png') })
  }
  console.log('saved to', out)
} finally {
  await context.close(); site.server.close(); rmSync(work, { recursive: true, force: true })
}
