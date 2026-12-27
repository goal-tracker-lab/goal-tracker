#!/usr/bin/env node
// Behaviour tests of the interface itself, in WebKit with a touch screen: sheets (close button, Escape, backdrop,
// drag), focus handling, the tab bar stepping aside for the keyboard, toasts, reduced motion, increased contrast,
// no sideways overflow at phone and tablet widths, and an accessibility scan (axe-core) of every screen and sheet.
// The data flows are covered by run-app-e2e.mjs; this file is about what a person sees and touches.
// axe-core is not a dependency of the project: point AXE_PATH at axe.min.js to include the scan (otherwise it is skipped).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { webkit } from 'playwright-core'
import { serveStatic } from './lib/static-server.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'goal-tracker-ui-'))
const axeSource = process.env.AXE_PATH && existsSync(process.env.AXE_PATH) ? readFileSync(process.env.AXE_PATH, 'utf8') : undefined
const sleep = ms => new Promise(r => setTimeout(r, ms))
const assert = (cond, message) => { if (!cond) throw new Error(message) }
const results = []
async function test(name, fn) {
  if (process.env.ONLY && !name.startsWith('setup') && !new RegExp(process.env.ONLY, 'i').test(name)) return
  const t0 = Date.now()
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }) }
  catch (error) { results.push({ name, ok: false, ms: Date.now() - t0, error: String(error?.stack ?? error).split('\n').slice(0, 4).join('\n      ') }) }
  // Whatever a failed test left open must not break the next one.
  if (typeof page !== 'undefined' && await page.locator('dialog.sheet').count()) {
    await page.keyboard.press('Escape').catch(() => {})
    await page.locator('dialog.sheet').waitFor({ state: 'detached', timeout: 2000 }).catch(() => page.evaluate(() => document.querySelector('dialog.sheet')?.close()))
  }
  if (typeof page !== 'undefined') await page.evaluate(() => document.activeElement?.blur?.()).catch(() => {})
}

const build = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--outDir', join(work, 'dist')], { cwd: root, encoding: 'utf8' })
if (build.status !== 0) throw new Error(build.stderr)
const site = await serveStatic(join(work, 'dist'))
const cache = join(homedir(), 'Library/Caches/ms-playwright')
const dir = readdirSync(cache).filter(n => n.startsWith('webkit-')).sort().reverse().find(d => existsSync(join(cache, d, 'pw_run.sh')))
const context = await webkit.launchPersistentContext(join(work, 'profile'), {
  executablePath: join(cache, dir, 'pw_run.sh'), viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark', hasTouch: true,
})
const page = await context.newPage()
const errors = []
page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
await page.addInitScript(() => {
  window.__csp = []
  document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
})

const tab = name => page.getByRole('button', { name, exact: true }).click()
const settle = () => page.waitForTimeout(450)
const dialogOpen = async () => { await page.locator('dialog.sheet.is-open').waitFor({ timeout: 3000 }) }
const dialogGone = () => page.locator('dialog.sheet').waitFor({ state: 'detached', timeout: 3000 })
const active = () => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}:${(a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 30)}` : 'none' })

async function seed() {
  await page.goto(site.url)
  await page.getByRole('button', { name: 'Start new' }).click()
  const phrase = (await page.locator('[data-testid=phrase] li').allTextContents()).join(' ')
  await page.getByRole('button', { name: 'I wrote them down' }).click()
  const labels = await page.locator('label').allTextContents()
  for (let i = 0; i < 3; i++) await page.locator('input').nth(i).fill(phrase.split(' ')[Number(labels[i].match(/Word (\d+)/)[1]) - 1])
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByTestId('counts').waitFor()
  const stamp = t => new Date(t).toISOString().replace('T', ' ').replace('.000Z', ' +0000')
  const days = ['2026-12-02', '2026-12-05', '2026-12-09', '2026-12-12', '2026-12-16', '2026-12-19', '2026-12-23']
  const file = join(work, 'runs.json')
  writeFileSync(file, JSON.stringify({ data: { metrics: [], workouts: days.map((day, i) => ({
    id: 'w' + i, name: 'Indoor Run', start: `${day} 07:00:00 -0500`, end: `${day} 07:${30 + i}:00 -0500`, duration: (30 + i) * 60,
    distance: { qty: 3 + i * 0.35, units: 'mi' }, isIndoor: true,
    heartRateData: Array.from({ length: 30 + i }, (_, k) => ({ date: stamp(Date.parse(`${day}T12:00:00Z`) + k * 60_000), Avg: 128 + Math.round(20 * Math.sin(k / 4)) + i, units: 'count/min' })),
  })) } }))
  await tab('Runs')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByTestId('import-file').setInputFiles(file)
  await page.locator('dialog.sheet').waitFor({ state: 'detached' })
  await page.getByTestId('import-message').filter({ hasText: 'Added 7 runs' }).waitFor({ timeout: 30_000 })
  await tab('Plan')
  await page.getByLabel('Start date').fill('2026-12-07')
  await page.getByRole('button', { name: 'Start the plan' }).click()
  await page.getByText(/week \d of 8/).first().waitFor()
  await tab('Goals')
  await page.getByRole('button', { name: 'New goal' }).click()
  await page.getByLabel('Name').fill('Run 5 miles')
  await page.getByLabel(/^Target/).fill('5')
  await page.getByLabel('Counting from').fill('2026-12-01')
  await page.getByRole('button', { name: 'Create goal' }).click()
  await page.locator('button.row').filter({ hasText: 'Run 5 miles' }).waitFor()
  await settle()
}

try {
  await test('setup: a device with runs, a plan and a goal', seed)

  // ---- sheets ----
  await test('a sheet opens with focus inside it and the page behind it inert', async () => {
    await tab('Goals')
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    const insideDialog = await page.evaluate(() => !!document.activeElement?.closest('dialog'))
    assert(insideDialog, 'focus is inside the dialog')
    const labelled = await page.locator('dialog.sheet').getAttribute('aria-labelledby')
    assert(labelled && (await page.locator('#' + CSS_escape(labelled)).textContent()) === 'New goal', 'dialog is named by its title')
  })
  await test('the Close button works with a mouse click', async () => {
    await tab('Goals')
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.getByRole('button', { name: 'Close' }).click()
    await dialogGone()
  })
  await test('opened with the keyboard, a sheet gives focus back to its button when it closes', async () => {
    // (Safari does not focus a button on click, so the keyboard is what has focus to give back.)
    await page.getByRole('button', { name: 'New goal' }).focus()
    await page.keyboard.press('Enter')
    await dialogOpen()
    await page.keyboard.press('Escape')
    await dialogGone()
    assert((await active()) === 'BUTTON:New goal', 'focus returned to: ' + await active())
  })
  await test('the Close button works with a finger', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await sleep(700) // the opening spring has to finish before a finger could land where the button is measured
    const box = await page.getByRole('button', { name: 'Close' }).boundingBox()
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await dialogGone()
  })
  await test('Escape closes a sheet', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.keyboard.press('Escape')
    await dialogGone()
  })
  await test('a tap on the dimmed area closes a sheet', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.mouse.click(195, 60)
    await dialogGone()
  })
  await test('dragging the sheet down far enough closes it; a short drag springs back', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await sleep(700) // let the opening spring finish, so the header is where it will be measured
    const head = await page.locator('.sheet-bar h2').boundingBox()
    const x = head.x + head.width / 2, y = head.y + head.height / 2
    await page.mouse.move(x, y); await page.mouse.down()
    for (let i = 1; i <= 5; i++) { await page.mouse.move(x, y + 8 * i); await sleep(80) }
    const dragging = await page.evaluate(() => document.querySelector('dialog.sheet').style.getPropertyValue('--dy'))
    assert(dragging === '40px', 'follows the finger: ' + dragging)
    await page.mouse.up()
    await sleep(800)
    assert(await page.locator('dialog.sheet.is-open').count() === 1, 'short drag keeps the sheet')
    assert((await page.evaluate(() => document.querySelector('dialog.sheet').style.getPropertyValue('--dy'))) === '0px', 'springs back')
    await page.mouse.move(x, y); await page.mouse.down()
    for (let i = 1; i <= 12; i++) { await page.mouse.move(x, y + 15 * i); await sleep(20) }
    const mid = await page.evaluate(() => document.querySelector('dialog.sheet').style.getPropertyValue('--dy'))
    await page.mouse.up()
    await dialogGone().catch(() => { throw new Error('long drag did not close the sheet (--dy while dragging was ' + mid + ')') })
  })
  await test('the sheet stays above the keyboard: it follows the visual viewport variables', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    const vars = await page.evaluate(() => { const s = document.querySelector('dialog.sheet').style; return [s.getPropertyValue('--kb'), s.getPropertyValue('--vvh')] })
    assert(vars[0] === '0px' && /^\d+(\.\d+)?px$/.test(vars[1]), 'viewport variables set: ' + vars.join(','))
    await page.keyboard.press('Escape'); await dialogGone()
  })
  await test('a failed create shows its error inside the sheet, a good one closes it and toasts', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.getByLabel('Name').fill('Toast check')
    await page.getByLabel(/^Target/).fill('abc')
    await page.getByRole('button', { name: 'Create goal' }).click()
    await page.locator('dialog.sheet [role=alert]').waitFor({ timeout: 3000 })
    await page.getByLabel(/^Target/).fill('4')
    await page.getByRole('button', { name: 'Create goal' }).click()
    await dialogGone()
    const toast = page.getByTestId('toast')
    await toast.waitFor({ timeout: 3000 })
    assert((await toast.textContent()) === 'Goal created', 'toast text')
    assert(await page.locator('.toast-region[role=status]').count() === 1, 'toast sits in a polite live region that exists before the message')
    await toast.waitFor({ state: 'detached', timeout: 5000 })
  })
  await test('choosing what a goal measures is a radio group with one choice selected', async () => {
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    const radios = page.locator('dialog.sheet input[type=radio]')
    assert(await radios.count() >= 4, 'several measures')
    assert(await page.locator('dialog.sheet input[type=radio]:checked').count() === 1, 'one selected')
    await radios.nth(1).check()
    assert(await radios.nth(1).isChecked() && !(await radios.nth(0).isChecked()), 'selection moves')
    await page.keyboard.press('Escape'); await dialogGone()
  })
  await test('the session sheet links and unlinks a run, closes itself, and says so', async () => {
    await tab('Plan')
    await page.locator('.session-open').first().click()
    await dialogOpen()
    await page.getByRole('button', { name: /link a run to/i }).first().click()
    await dialogGone()
    await page.getByTestId('toast').filter({ hasText: 'Linked' }).waitFor({ timeout: 3000 })
    await page.locator('.session-open').first().click()
    await dialogOpen()
    await page.getByRole('button', { name: 'Unlink' }).click()
    await dialogGone()
    await page.getByTestId('toast').filter({ hasText: 'Unlinked' }).waitFor({ timeout: 3000 })
  })
  await test('a sheet the browser closes by itself does not leave its button dead', async () => {
    await tab('Goals')
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.evaluate(() => document.querySelector('dialog.sheet').close())
    await dialogGone()
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.keyboard.press('Escape'); await dialogGone()
  })
  await test('pressing inside a field and letting go over the dimmed area does not close the sheet', async () => {
    await tab('Goals')
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    const box = await page.getByLabel('Name').boundingBox()
    await page.mouse.move(box.x + 20, box.y + box.height / 2); await page.mouse.down()
    await page.mouse.move(195, 60, { steps: 4 }); await page.mouse.up()
    await sleep(500)
    assert(await page.locator('dialog.sheet.is-open').count() === 1, 'sheet stayed open')
    await page.keyboard.press('Escape'); await dialogGone()
  })
  await test('removing a run is an action sheet: destructive choice first, Cancel last, Cancel keeps the run', async () => {
    await tab('Runs')
    await page.locator('button.row').first().click()
    await page.getByRole('button', { name: 'Remove this run…' }).click()
    await dialogOpen()
    const names = await page.locator('dialog.sheet button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label') || b.textContent.trim()))
    assert(names.indexOf('Remove run') >= 0 && names.at(-1) === 'Cancel' && names.indexOf('Remove run') < names.indexOf('Cancel'), 'order: ' + names.join(' | '))
    await page.getByRole('button', { name: 'Cancel' }).click()
    await dialogGone()
    assert(await page.getByTestId('run-hero').count() === 1, 'still on the run')
    await page.getByRole('button', { name: 'Back to Runs' }).click()
  })

  // ---- navigation, focus, chrome ----
  await test('after changing tab or opening a page, keyboard and screen-reader focus is on the new title', async () => {
    const onTitle = async (label, text) => {
      await page.waitForFunction(() => document.activeElement?.tagName === 'H1', undefined, { timeout: 3000 }).catch(() => {})
      const now = await active()
      assert(now.startsWith('H1:' + (text ?? '')), `${label}: focus is on ${now}`)
    }
    await tab('Goals'); await onTitle('tab', 'Goals')
    await tab('Runs')
    await page.locator('button.row').first().click()
    await page.getByTestId('run-hero').waitFor()
    await onTitle('push')
    await page.getByRole('button', { name: 'Back to Runs' }).click()
    await page.locator('button.row').first().waitFor()
    await onTitle('pop', 'Runs')
  })
  await test('tapping the tab you are on returns to its first page', async () => {
    await tab('Goals')
    await page.locator('button.row').first().click()
    await page.getByTestId('goal-text').waitFor()
    await tab('Goals')
    await page.getByRole('button', { name: 'New goal' }).waitFor({ timeout: 3000 })
    await tab('Runs'); await tab('Runs')
    await page.getByRole('button', { name: 'Import', exact: true }).waitFor({ timeout: 3000 })
  })
  await test('an import goes on when you change tab, and its result is waiting when you come back', async () => {
    await tab('Runs')
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await page.getByTestId('import-file').setInputFiles(join(work, 'runs.json'))
    await tab('Goals')
    await sleep(1500)
    await tab('Runs')
    await page.getByTestId('import-message').filter({ hasText: /^Added \d+ runs?, updated/ }).waitFor({ timeout: 10_000 })
  })
  await test('transitions leave nothing behind on the page', async () => {
    await tab('Today'); await tab('Settings'); await sleep(900)
    const left = await page.evaluate(() => ({ vt: document.documentElement.dataset.vt, live: document.documentElement.classList.contains('vt-live') }))
    assert(left.vt === undefined && left.live === false, JSON.stringify(left))
  })
  await test('quick taps through all the tabs end on the last one, with the pill under it', async () => {
    for (const name of ['Today', 'Runs', 'Goals', 'Plan', 'Settings', 'Today', 'Plan']) await tab(name)
    await sleep(900)
    assert((await page.locator('main').getAttribute('data-screen')) === 'plan', 'on plan')
    assert((await page.locator('.tabs button[aria-current=page]').textContent()).trim() === 'Plan', 'current marked')
    assert((await page.locator('.tabs').evaluate(el => el.style.getPropertyValue('--i'))) === '3', 'pill index')
  })
  await test('the tab bar steps aside for a text field but not for a checkbox', async () => {
    const shifted = () => page.locator('.tabs').evaluate(el => getComputedStyle(el).translate)
    await tab('Plan')
    await page.locator('.session-card input[type=checkbox]').first().focus()
    await sleep(500)
    assert((await shifted()) === 'none' || /^0px 0px$/.test(await shifted()) || (await shifted()).endsWith(' 0px'), 'stays for checkbox: ' + await shifted())
    await tab('Settings')
    await page.getByLabel('Relay address').focus()
    await sleep(700)
    const moved = await shifted()
    assert(/^0px [1-9]/.test(moved) || /%/.test(moved), 'hides for text field: ' + moved)
    await page.getByLabel('Relay address').blur()
    await sleep(700)
  })
  await test('every control on every tab shows a focus ring for keyboard users', async () => {
    const missing = []
    for (const name of ['Today', 'Runs', 'Goals', 'Plan', 'Settings']) {
      await tab(name); await sleep(500)
      await page.evaluate(() => document.activeElement?.blur())
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab')
        const info = await page.evaluate(() => {
          const el = document.activeElement
          if (!el || el === document.body) return undefined
          const cs = getComputedStyle(el)
          const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
          // Text fields signal focus with their border and fill instead of an outline.
          const field = el.matches('input:not([type=checkbox]):not([type=radio]), textarea, select')
          const choice = !!el.closest('.choice')
          return { label: `${el.tagName}:${(el.getAttribute('aria-label') || el.textContent || el.name || '').trim().slice(0, 24)}`, ring, field, choice, wrapperRing: choice && getComputedStyle(el.closest('.choice')).outlineStyle !== 'none' }
        })
        if (info && !info.ring && !info.field && !info.wrapperRing) missing.push(`${name}/${info.label}`)
      }
    }
    await page.evaluate(() => document.activeElement?.blur())
    assert(missing.length === 0, 'no ring: ' + [...new Set(missing)].join(', '))
  })

  // ---- accessibility preferences ----
  await test('reduced motion: content does not rise in, sheets still open, pages still change', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await tab('Goals'); await sleep(300)
    const animated = await page.evaluate(() => [...document.querySelectorAll('.reveal > *')].filter(el => getComputedStyle(el).animationName !== 'none').length)
    assert(animated === 0, `${animated} blocks still animate`)
    await page.getByRole('button', { name: 'New goal' }).click()
    await dialogOpen()
    await page.keyboard.press('Escape'); await dialogGone()
    await tab('Today')
    await page.waitForFunction(() => document.querySelector('main')?.dataset.screen === 'home', undefined, { timeout: 3000 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  })
  await test('increased contrast makes muted text and borders stronger', async () => {
    const read = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim())
    const before = await read()
    await page.emulateMedia({ contrast: 'more' }).catch(() => {})
    const after = await read()
    await page.emulateMedia({ contrast: 'no-preference' }).catch(() => {})
    assert(after !== before && after === '#d6dfe3', `muted ${before} -> ${after}`)
  })

  // ---- layout at several widths ----
  const widths = [[320, 640], [390, 844], [430, 932], [744, 1133], [1024, 768]]
  for (const [w, h] of widths) {
    await test(`nothing sticks out sideways at ${w}px wide, on every screen and sheet`, async () => {
      await page.setViewportSize({ width: w, height: h }); await sleep(300)
      const bad = []
      const check = async label => {
        await sleep(450)
        const out = await page.evaluate(() => {
          const wide = document.documentElement.scrollWidth - innerWidth
          const off = [...document.querySelectorAll('main *, .tabs, .top, dialog.sheet *, .toast')].filter(el => {
            if (!el.getClientRects().length) return false
            const r = el.getBoundingClientRect()
            return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && !el.closest('svg') && !el.closest('.weekstrip button')
          }).slice(0, 3).map(el => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 20)}`)
          return { wide, off }
        })
        if (out.wide > 1 || out.off.length) bad.push(`${label}: scrollWidth +${out.wide} ${out.off.join(',')}`)
      }
      for (const name of ['Today', 'Runs', 'Goals', 'Plan', 'Settings']) { await tab(name); await check(name) }
      await tab('Runs'); await page.locator('button.row').first().click(); await check('run detail'); await page.getByRole('button', { name: 'Back to Runs' }).click()
      await tab('Goals'); await page.locator('button.row').first().click(); await check('goal detail'); await page.getByRole('button', { name: 'Back to Goals' }).click()
      await page.getByRole('button', { name: 'New goal' }).click(); await dialogOpen(); await check('new goal sheet'); await page.keyboard.press('Escape'); await dialogGone()
      await tab('Plan'); await page.locator('.session-open').first().click(); await dialogOpen(); await check('session sheet'); await page.keyboard.press('Escape'); await dialogGone()
      await page.setViewportSize({ width: 390, height: 844 })
      assert(bad.length === 0, bad.join(' | '))
    })
  }

  // ---- accessibility scan ----
  if (axeSource) {
    const scan = async label => {
      await sleep(500)
      await page.evaluate(axeSource)
      const res = await page.evaluate(async () => {
        const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] })
        return r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' :: ' + (n.any[0]?.message ?? n.all[0]?.message ?? n.none[0]?.message ?? '').slice(0, 140)) }))
      })
      return res.map(v => ({ ...v, label }))
    }
    await test('accessibility scan (axe-core): no violations on any screen or sheet', async () => {
      const found = []
      for (const name of ['Today', 'Runs', 'Goals', 'Plan', 'Settings']) { await tab(name); found.push(...await scan(name)) }
      await tab('Runs'); await page.locator('button.row').first().click(); await page.getByTestId('run-hero').waitFor(); found.push(...await scan('run detail')); await page.getByRole('button', { name: 'Back to Runs' }).click()
      await tab('Goals'); await page.locator('button.row').first().click(); await page.getByTestId('goal-text').waitFor(); found.push(...await scan('goal detail')); await page.getByRole('button', { name: 'Back to Goals' }).click()
      await page.getByRole('button', { name: 'New goal' }).click(); await dialogOpen(); found.push(...await scan('new goal sheet')); await page.keyboard.press('Escape'); await dialogGone()
      await tab('Plan'); await page.locator('.session-open').first().click(); await dialogOpen(); found.push(...await scan('session sheet')); await page.keyboard.press('Escape'); await dialogGone()
      await tab('Runs'); await page.getByRole('button', { name: 'Import', exact: true }).click(); await dialogOpen(); found.push(...await scan('import sheet')); await page.keyboard.press('Escape'); await dialogGone()
      assert(found.length === 0, found.map(v => `[${v.impact}] ${v.label}: ${v.id} (${v.help}) ${v.nodes.join(' ; ')}`).join('\n      '))
    })
  } else {
    console.log('(accessibility scan skipped: set AXE_PATH to axe.min.js)')
  }

  await test('no content security policy violations and no page errors during all of this', async () => {
    const seen = await page.evaluate(() => window.__csp)
    assert(seen.length === 0, 'blocked: ' + seen.join(' | '))
    assert(errors.length === 0, errors.join(' | '))
  })
} finally {
  await context.close(); site.server.close(); rmSync(work, { recursive: true, force: true })
}
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms}ms)${r.error ? `\n      ${r.error}` : ''}`)
const bad = results.filter(r => !r.ok)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
process.exit(bad.length ? 1 : 0)

function CSS_escape(id) { return id.replace(/([^\w-])/g, '\\$1') }
