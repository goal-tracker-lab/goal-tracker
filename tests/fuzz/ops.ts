import { applyTemplate, type PlanTemplate } from '../../src/running/plan.ts'
import { importBatch } from '../../src/running/import.ts'
import { attachManualLog, logManualRun, setOverlay } from '../../src/running/overlay.ts'
import { encodeTraces, type Point } from '../../src/running/traces.ts'
import type { RunBatch, RunRecord } from '../../src/running/batch.ts'
import type { Settings } from '../../src/running/metrics.ts'
import { partialMerge, type Device, type Rng } from './kit.ts'

export const settingKeys = ['maxHr', 'restingHr', 'planStart', 'units'] as const
export const settings: Settings = { maxHr: 190, restingHr: 55, planStart: '2026-12-01' }

const smallTemplate = (key: string, n: number): PlanTemplate => ({
  key, title: `Template ${key}`, weeks: 2, phases: ['a', 'b'],
  sessions: Array.from({ length: n }, (_, i) => ({
    key: `s${i}`, week: 1 + (i % 2), title: `Session ${i}`, target: 't', details: 'd', lift: 'l', optional: i % 3 === 0,
  })),
})
const templates = [smallTemplate('tA', 3), smallTemplate('tB', 4)]

const day = (r: Rng) => `2026-12-${String(r.int(1, 28)).padStart(2, '0')}`
const iso = (r: Rng) => `${day(r)}T${String(r.int(0, 23)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}:00Z`

export function randomTrace(r: Rng, seconds: number, n: number, minute = false): Point[] {
  const ts = new Set<number>()
  for (let i = 0; i < n; i++) ts.add(minute ? r.int(0, Math.floor(seconds / 60)) * 60 : r.int(0, seconds))
  return [...ts].sort((a, b) => a - b).map(t => ({ t, bpm: r.int(60, 190) }))
}

/** A run record shaped like what parseHae/parseApple return. */
export function randomRun(r: Rng, keys: readonly string[]): RunRecord {
  const start = Date.parse(`${day(r)}T07:00:00Z`) + r.int(0, 3) * 3_600_000
  const seconds = r.int(600, 3600)
  const end = start + (seconds + r.pick([0, 0, 120])) * 1000
  const minute = r.chance(0.3) && !process.env.FUZZ_NO_MINUTE
  const run: RunRecord = {
    sourceKey: r.pick(keys), origin: 'hae', start, end, day: new Date(start).toISOString().slice(0, 10), seconds,
    traces: { hr: randomTrace(r, seconds, r.int(0, 40), minute), recovery: randomTrace(r, 300, r.int(0, 6)).filter(p => p.t > 0) },
  }
  if (minute && run.traces.hr.length) run.minuteBuckets = true
  if (r.chance(0.5)) run.miles = r.int(10, 80) / 10
  if (r.chance(0.3)) run.title = `Run ${r.int(1, 9)}`
  return run
}

export function randomBatch(r: Rng, keys: readonly string[]): RunBatch {
  // Parsers never return one source key twice in a batch (parseHae keeps the richer twin, parseApple keys a Map).
  const runs = [...new Map(Array.from({ length: r.int(1, 3) }, () => randomRun(r, keys)).map(run => [run.sourceKey, run])).values()]
  const restingDays = Array.from({ length: r.int(0, 2) }, () => {
    const d = day(r)
    return { day: d, rhr: r.int(45, 70), t: Date.parse(`${d}T06:00:00Z`) + r.int(0, 3) * 60_000 }
  })
  return { runs, restingDays, ignored: 0 }
}

/** Errors a real user action can legitimately hit (acting on something another device has not shown yet, invalid pairs). */
const expected = [/does not exist/, /Select an imported run/, /no treadmill data/, /is not in plan/]

export interface History { removed: Set<string>; restored: Set<string>; counts: Record<string, number> }

/** Applies one random user action (or a sync / time step) to a random device. */
export async function randomStep(r: Rng, devices: Device[], advance: (ms: number) => void, history: History, log: string[]) {
  const d = r.pick(devices)
  const { domain, store } = d
  const live = async (table: Parameters<typeof store.list>[0]) => store.list(table)
  const kinds = [
    'goalCreate', 'goalUpdate', 'goalRemove', 'planApply', 'slotAdd', 'slotMove', 'tick', 'untick', 'link', 'unlink',
    'noteImport', 'obsRemove', 'obsRestore', 'annotationSet', 'annotationClear', 'settingsSet', 'manualLog', 'attach',
    'seriesWrite', 'importBatch', 'overlay', 'pause', 'pause', 'sync', 'sync', 'sync', 'partialSync',
  ] as const
  const kind = r.pick(kinds)
  history.counts[kind] = (history.counts[kind] ?? 0) + 1
  log.push(`${d.name}:${kind}`)
  try {
    switch (kind) {
      case 'goalCreate':
        await domain.goals.create({ domain: 'running', title: `G${r.int(1, 99)}`, metricKey: 'run.miles', direction: r.pick(['increase', 'decrease', 'hit'] as const), target: r.chance(0.5) ? r.int(1, 30) : null, unit: 'mi', startDay: day(r) })
        break
      case 'goalUpdate': {
        const goals = await live('goal'); if (!goals.length) break
        await domain.goals.update(r.pick(goals).id, r.pick([{ title: `T${r.int(1, 99)}` }, { status: r.pick(['active', 'done', 'dropped'] as const) }, { target: r.int(1, 50) }, { endDay: day(r) }]))
        break
      }
      case 'goalRemove': { const goals = await live('goal'); if (goals.length) await domain.goals.remove(r.pick(goals).id); break }
      case 'planApply': {
        const goals = await store.list('goal', { includeDeleted: true }); if (!goals.length) break
        await applyTemplate(domain, { goalId: r.pick(goals).id, template: r.pick(templates), startDay: day(r) })
        break
      }
      case 'slotAdd': {
        const plans = await live('plan'); if (!plans.length) break
        const plan = r.pick(plans).id
        const slots = await domain.slots.list(plan)
        const after = r.chance(0.3) ? undefined : r.chance(0.3) || !slots.length ? null : r.pick(slots).id
        await domain.slots.add(plan, { title: `S${r.int(1, 99)}`, optional: r.chance(0.2) }, { after })
        break
      }
      case 'slotMove': {
        const slots = (await live('slot')).filter(s => typeof s.planId === 'string'); if (!slots.length) break
        const slot = r.pick(slots)
        const siblings = (await domain.slots.list(slot.planId as string)).filter(s => s.id !== slot.id)
        await domain.slots.move(slot.id, { after: siblings.length && r.chance(0.7) ? r.pick(siblings).id : null })
        break
      }
      case 'tick': case 'untick': {
        const slots = await live('slot'); if (!slots.length) break
        await domain.slots.setDone(r.pick(slots).id, kind === 'tick' ? iso(r) : null)
        break
      }
      case 'link': {
        const slots = await live('slot'); const obs = (await live('observation')).filter(o => o.kind === 'run')
        if (!slots.length || !obs.length) break
        await domain.links.link(r.pick(slots).id, r.pick(obs).id)
        break
      }
      case 'unlink': {
        const links = await live('link'); if (!links.length) break
        const link = r.pick(links)
        await domain.links.unlink(link.slotId as string, link.observationId as string)
        break
      }
      case 'noteImport':
        await domain.observations.import({ domain: 'misc', kind: 'note', sourceKey: `n${r.int(1, 4)}`, occurredAt: iso(r), day: day(r), source: 'test', payload: { v: r.int(1, 9) } })
        break
      case 'obsRemove': {
        const obs = await live('observation'); if (!obs.length) break
        const id = r.pick(obs).id
        await domain.observations.remove(id); history.removed.add(id)
        break
      }
      case 'obsRestore': {
        const gone = (await store.list('observation', { includeDeleted: true })).filter(o => o.isDeleted); if (!gone.length) break
        const id = r.pick(gone).id
        await store.restore('observation', id); history.restored.add(id)
        break
      }
      case 'annotationSet': {
        const obs = await live('observation'); if (!obs.length) break
        await domain.annotations.set(r.pick(obs).id, r.pick(['rpe', 'feel', 'x']), r.int(1, 10))
        break
      }
      case 'annotationClear': {
        const obs = await live('observation'); if (!obs.length) break
        await domain.annotations.clear(r.pick(obs).id, r.pick(['rpe', 'feel', 'x']))
        break
      }
      case 'settingsSet':
        await domain.settings.set(r.pick(settingKeys), r.pick([r.int(40, 200), `v${r.int(1, 9)}`, null, { a: r.int(1, 3) }]))
        break
      case 'manualLog':
        await logManualRun(domain, { key: `m${r.int(1, 3)}`, day: day(r), seconds: r.int(600, 3600), overlay: { mph: r.int(30, 80) / 10, notes: r.chance(0.5) ? `n${r.int(1, 5)}` : undefined } })
        break
      case 'attach': {
        const obs = (await live('observation')).filter(o => o.kind === 'run')
        const logs = obs.filter(o => JSON.parse(o.payload as string).origin === 'manual')
        const runs = obs.filter(o => JSON.parse(o.payload as string).origin !== 'manual')
        if (!logs.length || !runs.length) break
        await attachManualLog(domain, r.pick(runs).id, r.pick(logs).id)
        break
      }
      case 'seriesWrite': {
        const obs = await live('observation'); if (!obs.length) break
        const o = r.pick(obs)
        const bytes = o.kind === 'run'
          ? encodeTraces({ hr: randomTrace(r, 1800, r.int(0, 8)), recovery: [] })
          : Uint8Array.from({ length: r.int(0, 60) }, () => r.int(0, 255))
        await domain.observations.setSeries(o.id, bytes)
        break
      }
      case 'importBatch':
        await importBatch(domain, randomBatch(r, ['hae:1', 'hae:2', 'hae:3', 'hae:4']), settings)
        break
      case 'overlay': {
        const obs = (await live('observation')).filter(o => o.kind === 'run'); if (!obs.length) break
        await setOverlay(domain, r.pick(obs).id, r.pick([{ incline: r.int(0, 10) }, { notes: `x${r.int(1, 3)}` }, { lift: 'upper' as const }, { mph: undefined }]))
        break
      }
      case 'pause': advance(r.pick([0, 0, 1, 5, 100, 2000])); break
      case 'sync': {
        const [a, b] = r.shuffle(devices)
        const mode = r.int(0, 3)
        if (mode === 0) a!.store.mergeFrom(b!.store)
        else if (mode === 1) { a!.store.mergeFrom(b!.store); b!.store.mergeFrom(a!.store) }
        else if (mode === 2) { b!.store.mergeFrom(a!.store); a!.store.mergeFrom(b!.store); a!.store.mergeFrom(b!.store) }
        else { a!.store.mergeFrom(b!.store); a!.store.mergeFrom(b!.store); b!.store.mergeFrom(a!.store) }
        break
      }
      case 'partialSync': {
        const [a, b] = r.shuffle(devices)
        if (process.env.FUZZ_NO_PARTIAL) { a!.store.mergeFrom(b!.store); break }
        partialMerge(a!.store, b!.store, () => r.chance(0.7), { rowPrefix: !process.env.FUZZ_ANY_ORDER })
        break
      }
    }
  } catch (error) {
    if (!(error instanceof Error)) throw new Error(`non-Error thrown by ${kind}: ${String(error)}`)
    if (!expected.some(p => p.test(error.message))) throw new Error(`${d.name}:${kind} threw unexpectedly: ${error.message}\nlog: ${log.slice(-15).join(', ')}`, { cause: error })
  }
}

/** Shared starting data on the first device, synced to all, so random actions have something to act on. */
export async function seedState(r: Rng, devices: Device[]) {
  const { domain } = devices[0]!
  for (let i = 0; i < 2; i++) {
    const goal = await domain.goals.create({ domain: 'running', title: `Seed ${i}`, metricKey: 'run.miles', direction: 'increase', target: 10, unit: 'mi', startDay: day(r) })
    await applyTemplate(domain, { goalId: goal, template: r.pick(templates), startDay: day(r) })
  }
  await importBatch(domain, randomBatch(r, ['hae:1', 'hae:2', 'hae:3', 'hae:4']), settings)
  await importBatch(domain, randomBatch(r, ['hae:1', 'hae:2', 'hae:3', 'hae:4']), settings)
  await logManualRun(domain, { key: 'm1', day: day(r), seconds: 1800, overlay: { mph: 5, notes: 'seed' } })
  await domain.observations.import({ domain: 'misc', kind: 'note', sourceKey: 'n1', occurredAt: iso(r), day: day(r), source: 'test', payload: { v: 0 } })
  await domain.settings.set('maxHr', 190)
  for (const other of devices.slice(1)) other.store.mergeFrom(devices[0]!.store)
}
