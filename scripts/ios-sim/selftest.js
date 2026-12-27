// Runs INSIDE the app in real iOS Safari (the Simulator), driven by scripts/run-ios-sim.mjs, which injects it into a
// copy of the build. It uses the app like a person would (clicks, typing) and reports each stage to the host over HTTP.
// Phases survive page reloads through localStorage 'st.phase'. Only active when the address ends in #selftest.
;(() => {
  const LOG = window.__ST_LOG
  if (!LOG || (location.hash !== '#selftest' && !localStorage.getItem('st.phase'))) return
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const send = (stage, data = {}) => fetch(LOG + '/event', { method: 'POST', body: JSON.stringify({ stage, ...data }) }).catch(() => {})
  const gate = name => fetch(LOG + '/gate/' + name).then(r => r.text())
  // A picture from the Simulator takes about half a minute, so only the screens worth looking at are taken.
  const picture = new Set(['01-welcome', '04-today-empty', '06-run-detail', '07-log-run', '09-goals', '10-goal-detail', '11-plan', '12-today', '13-settings', '15-offline'])
  const shot = name => (picture.has(name) ? fetch(LOG + '/shot/' + name).then(r => r.text()) : Promise.resolve())
  const text = () => document.body.innerText.replace(/\s+/g, ' ')
  async function waitFor(check, label, ms = 60000) {
    const t0 = Date.now()
    for (;;) {
      let v
      try { v = check() } catch { v = undefined }
      if (v) return v
      if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + label + ' | page: ' + text().slice(0, 400))
      await sleep(100)
    }
  }
  const visible = el => !!el && el.getClientRects().length > 0
  const button = name => [...document.querySelectorAll('button')].find(b => visible(b) && (b.textContent.trim() === name || b.getAttribute('aria-label') === name))
  const clickButton = async name => { const b = await waitFor(() => button(name), 'button ' + name); b.click(); await sleep(50) }
  const field = label => {
    const l = [...document.querySelectorAll('label')].find(x => x.textContent.trim().startsWith(label))
    return l && l.querySelector('input, textarea, select')
  }
  const setValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const fill = async (label, value) => setValue(await waitFor(() => field(label), 'field ' + label), value)
  const counts = () => document.querySelector('[data-testid=counts]')?.textContent.trim()
  const tab = name => clickButton(name)
  const stamp = t => new Date(t).toISOString().replace('T', ' ').replace('.000Z', ' +0000')
  const hae = () => {
    const days = ['2026-12-02', '2026-12-05', '2026-12-09', '2026-12-12', '2026-12-16', '2026-12-19', '2026-12-23']
    return JSON.stringify({ data: { metrics: [], workouts: days.map((day, i) => ({
      id: 'w' + i, name: 'Indoor Run', start: `${day} 07:00:00 -0500`, end: `${day} 07:${30 + i}:00 -0500`, duration: (30 + i) * 60,
      distance: { qty: 3 + i * 0.35, units: 'mi' }, isIndoor: true,
      heartRateData: Array.from({ length: 30 + i }, (_, k) => ({ date: stamp(Date.parse(`${day}T12:00:00Z`) + k * 60_000), Avg: 128 + Math.round(20 * Math.sin(k / 4)) + i, units: 'count/min' })),
    })) } })
  }
  // A real-layout audit: what a thumb or the layout could trip over on this screen.
  const audit = name => {
    const small = [], clipped = []
    for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]):not([hidden]), select, textarea, summary')) {
      if (!visible(el)) continue
      const r = el.getBoundingClientRect()
      if (el.type === 'checkbox') { const lr = (el.closest('label') ?? el).getBoundingClientRect(); if (lr.height >= 43.5 && lr.width >= 43.5) continue }
      if (r.height < 43.5 || r.width < 43.5) small.push(`${el.tagName.toLowerCase()}:${(el.textContent || el.name || el.getAttribute('aria-label') || '').trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`)
    }
    for (const el of document.querySelectorAll('main *, nav *')) {
      if (!visible(el)) continue
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.clientWidth > 0) clipped.push(el.tagName.toLowerCase() + ':' + (el.textContent || '').trim().slice(0, 20))
    }
    return send('audit', { name, small, clipped: clipped.slice(0, 8), pageOverflow: document.documentElement.scrollWidth > innerWidth, width: innerWidth, height: innerHeight })
  }
  const step = async name => { await send('step', { name }) }
  const phase = () => localStorage.getItem('st.phase') ?? 'start'
  const setPhase = p => localStorage.setItem('st.phase', p)

  document.addEventListener('securitypolicyviolation', e => send('csp', { directive: e.violatedDirective, blocked: e.blockedURI }))
  window.addEventListener('error', e => send('pageerror', { message: String(e.message) }))
  window.addEventListener('unhandledrejection', e => send('pageerror', { message: 'unhandled rejection: ' + String(e.reason && e.reason.message || e.reason) }))

  async function start() {
    await send('env', {
      ua: navigator.userAgent, secure: isSecureContext, isolated: crossOriginIsolated, opfs: !!(navigator.storage && navigator.storage.getDirectory),
      sw: 'serviceWorker' in navigator, standalone: matchMedia('(display-mode: standalone)').matches, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      worker: typeof Worker, wasm: typeof WebAssembly, locks: !!navigator.locks, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
    await waitFor(() => document.querySelector('h1')?.textContent === 'Goal Tracker', 'welcome')
    await send('hint', { shown: !!document.querySelector('[data-testid=home-screen-hint]') })
    await shot('01-welcome'); await audit('welcome')
    await clickButton('Start new')
    await waitFor(() => document.querySelectorAll('[data-testid=phrase] li').length === 24, '24 words')
    const words = [...document.querySelectorAll('[data-testid=phrase] li')].map(li => li.textContent)
    await send('phrase', { phrase: words.join(' ') })
    await shot('02-phrase'); await audit('phrase')
    await clickButton('I wrote them down')
    await waitFor(() => /^Word \d+/.test(document.querySelector('label')?.textContent ?? ''), 'confirm step')
    const labels = [...document.querySelectorAll('label')]
    for (const l of labels) { const n = Number(l.textContent.match(/Word (\d+)/)[1]); setValue(l.querySelector('input'), words[n - 1]) }
    await shot('03-confirm'); await audit('confirm')
    await clickButton('Continue')
    await waitFor(() => counts() === '0 goals · 0 runs', 'empty home after opening the database (Evolu in iOS WebKit)')
    await step('database opened')
    await shot('04-today-empty'); await audit('today-empty')

    await tab('Runs')
    await clickButton('Import')
    await waitFor(() => document.querySelector('[data-testid=import-file]'), 'import input')
    const input = document.querySelector('[data-testid=import-file]')
    const dt = new DataTransfer(); dt.items.add(new File([hae()], 'runs.json', { type: 'application/json' }))
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => document.querySelector('[data-testid=import-message]')?.textContent.includes('Added 7 runs'), 'import of 7 runs')
    await step('imported 7 runs')
    await shot('05-runs'); await audit('runs')
    document.querySelector('button.row').click()
    await waitFor(() => document.querySelector('svg.chart'), 'run chart')
    await shot('06-run-detail'); await audit('run-detail')
    await clickButton('Back to Runs')

    await clickButton('Log a treadmill run by hand')
    await fill('Minutes', '25'); await fill('Miles', '2.5')
    await shot('07-log-run'); await audit('log-run')
    await clickButton('Save run')
    await waitFor(() => [...document.querySelectorAll('button.row')].some(b => b.textContent.includes('by hand')), 'hand-logged run')
    await step('hand-logged run')

    await tab('Goals')
    await clickButton('New goal')
    await fill('Name', 'Run 5 miles'); await fill('Target', '5'); await fill('Counting from', '2026-12-01')
    await shot('08-new-goal'); await audit('new-goal')
    await clickButton('Create goal')
    await waitFor(() => [...document.querySelectorAll('button.row')].some(b => b.textContent.includes('Run 5 miles')), 'goal row')
    await shot('09-goals'); await audit('goals')
    ;[...document.querySelectorAll('button.row')].find(b => b.textContent.includes('Run 5 miles')).click()
    await waitFor(() => document.querySelector('svg.chart'), 'goal chart')
    await shot('10-goal-detail'); await audit('goal-detail')

    await tab('Plan')
    await fill('Start date', '2026-12-07')
    await clickButton('Start the plan')
    await waitFor(() => /week \d of 8/.test(text()), 'plan started')
    const box = await waitFor(() => document.querySelector('input[type=checkbox][aria-label$=" done"]'), 'a session checkbox')
    box.click()
    await waitFor(() => document.querySelector('input[type=checkbox][aria-label$=" done"]').checked, 'session ticked')
    await shot('11-plan'); await audit('plan')

    await tab('Today')
    await waitFor(() => counts() === '2 goals · 8 runs', 'counts after setup: ' + counts())
    await shot('12-today'); await audit('today')

    await tab('Settings')
    await waitFor(() => document.querySelector('[data-testid=owner-id]'), 'owner id')
    await send('storage', { persisted: await navigator.storage.persisted?.(), estimate: await navigator.storage.estimate?.().then(e => e.quota) })
    await shot('13-settings'); await audit('settings')
    await fill('Relay address', window.__ST_RELAY)
    setPhase('afterReload')
    await clickButton('Save and reconnect')
  }

  async function afterReload() {
    await waitFor(() => counts() === '2 goals · 8 runs', 'data after a reload (OPFS persistence)')
    await send('step', { name: 'data survived a reload' })
    await waitFor(() => text().includes('Syncing while the app is open.'), 'sync status on Today')
    await shot('14-today-syncing'); await audit('today-syncing')
    await send('ready-pair')
    await gate('pair-done')
    await waitFor(() => /^3 goals/.test(counts() ?? ''), 'desktop goal arrives on the phone: ' + counts(), 90000)
    await send('step', { name: 'goal from desktop arrived' })
    await tab('Goals')
    await clickButton('New goal')
    await fill('Name', 'From phone'); await fill('Counting from', '2026-12-01')
    await clickButton('Create goal')
    await waitFor(() => [...document.querySelectorAll('button.row')].some(b => b.textContent.includes('From phone')), 'phone goal row')
    await send('phone-wrote')
    await gate('desktop-verified')
    await tab('Today')
    setPhase('offline')
    await send('ready-offline', { controlled: !!navigator.serviceWorker?.controller })
    await gate('server-down')
    location.reload()
  }

  async function offline() {
    await waitFor(() => /^4 goals/.test(counts() ?? ''), 'app open with the server down: ' + counts(), 60000)
    // Proof the server really is gone: a file that cannot be in the cache must fail to load.
    const serverReachable = await fetch('./not-in-cache-' + Date.now() + '.txt', { cache: 'no-store' }).then(() => true, () => false)
    await send('offline-ok', { controlled: !!navigator.serviceWorker?.controller, serverReachable })
    await shot('15-offline'); await audit('offline')
    await gate('server-up')
    setPhase('done')
    await send('done')
  }

  // After the host killed Safari and opened the app again: the data must still be there (OPFS survives a process kill).
  async function relaunch() {
    await waitFor(() => /^4 goals · 8 runs/.test(counts() ?? ''), 'data after Safari was force-quit: ' + counts())
    await send('relaunch-ok', { controlled: !!navigator.serviceWorker?.controller })
    setPhase('finished')
  }

  ;(async () => {
    try {
      const p = phase()
      if (p === 'start') await start()
      else if (p === 'afterReload') await afterReload()
      else if (p === 'offline') await offline()
      else if (p === 'done') await relaunch()
    } catch (e) {
      await send('fail', { message: String(e && e.message || e), page: text().slice(0, 600) })
    }
  })()
})()
