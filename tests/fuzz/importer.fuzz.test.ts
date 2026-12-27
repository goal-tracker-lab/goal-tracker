import { describe, expect, it } from 'vitest'
import { importBatch, readRun } from '../../src/running/import.ts'
import { finalizeRun, type RunBatch } from '../../src/running/batch.ts'
import { dumpRows, forSeeds, fullSync, makeDevices, partialMerge, rng, type Device } from './kit.ts'
import { randomBatch, settings } from './ops.ts'

const timeout = 600_000
const keys = ['hae:a', 'hae:b', 'hae:c', 'hae:d', 'hae:e']

async function hrState(device: Device, id: string) {
  try {
    const run = await readRun(device.domain, id)
    return run ? run.facts.hr.length : 'absent'
  } catch (error) { return `error:${(error as Error).name}` }
}
const seriesState = async (device: Device, id: string) => {
  try { await device.domain.observations.getSeries(id); return 'ok' } catch (error) { return (error as Error).name }
}

describe('fuzz: importer on several devices', () => {
  it('Import_SequentialAcrossDevicesWithSyncBetween_TracesNeverShrinkAndRemovedStaysRemoved', async () => {
    await forSeeds('sequential import', async seed => {
      const r = rng(seed)
      const { devices, advance } = makeDevices(r, 2)
      const removed = new Set<string>()
      const ids = keys.map(k => devices[0]!.domain.observations.idFor('running', k))
      for (let step = 0; step < 30; step++) {
        const d = r.pick(devices)
        const before = new Map(await Promise.all(ids.map(async id => [id, await hrState(d, id)] as const)))
        if (r.chance(0.15)) {
          const live = (await d.store.list('observation')).filter(o => o.kind === 'run')
          if (live.length) { const id = r.pick(live).id; await d.domain.observations.remove(id); removed.add(id) }
        } else {
          const batch = randomBatch(r, keys)
          await importBatch(d.domain, batch, settings)
          // Re-importing the same batch at once changes no stored value.
          const rows = await dumpRows(d.store, { withUpdatedAt: false })
          if (r.chance(0.3)) { await importBatch(d.domain, batch, settings); expect(await dumpRows(d.store, { withUpdatedAt: false })).toEqual(rows) }
        }
        for (const id of ids) {
          // Average and maximum heart rate describe the trace that is kept (the batches carry no source avg/max).
          const run = await readRun(d.domain, id).catch(() => undefined)
          if (run && !process.env.FUZZ_SKIP_AVG) {
            const p = run.payload
            const derived = finalizeRun({ sourceKey: '', origin: 'hae', start: p.start, end: p.end, day: '', seconds: p.seconds, traces: { hr: run.facts.hr, recovery: [] }, ...(p.minuteBuckets === undefined ? {} : { minuteBuckets: p.minuteBuckets }) })
            if (process.env.DEBUG_AVG && (p.avg !== derived.avg)) console.log(JSON.stringify({ step, id, p, hr: run.facts.hr }))
            expect({ avg: p.avg, max: p.max }, `avg/max of ${id} on ${d.name} do not describe its trace`).toEqual({ avg: derived.avg, max: derived.max })
          }
          const was = before.get(id)!
          const now = await hrState(d, id)
          if (typeof was === 'number' && typeof now === 'number') expect(now, `trace of ${id} shrank on ${d.name}`).toBeGreaterThanOrEqual(was)
          expect(String(now)).not.toMatch(/^error/)
        }
        advance(r.pick([0, 1, 50]))
        fullSync(devices.map(x => x.store))
      }
      for (const id of removed) expect(await devices[1]!.domain.observations.status(id)).toBe('removed')
    })
  }, timeout)

  it('Import_ConcurrentOfflineImportsInRandomOrder_ConvergesKeepsRemovalsAndHealsOnNextImport', async () => {
    const outcomes = { lostFinerTrace: 0, mismatchAfterSync: 0, runsChecked: 0 }
    await forSeeds('concurrent import', async seed => {
      const r = rng(seed)
      const { devices, advance } = makeDevices(r, r.pick([2, 3]))
      const batches: RunBatch[] = Array.from({ length: r.int(2, 5) }, () => randomBatch(r, keys))
      const removed = new Set<string>()
      const best = new Map<string, number>()
      for (let step = 0; step < r.int(30, 50); step++) {
        const d = r.pick(devices)
        const action = r.int(0, 9)
        if (action <= 4) {
          const batch = r.pick(batches)
          await importBatch(d.domain, batch, settings)
          for (const run of batch.runs) {
            const id = d.domain.observations.idFor('running', run.sourceKey)
            const n = await hrState(d, id)
            if (typeof n === 'number') best.set(id, Math.max(best.get(id) ?? 0, n))
          }
        } else if (action === 5) {
          const live = (await d.store.list('observation')).filter(o => o.kind === 'run')
          if (live.length) { const id = r.pick(live).id; await d.domain.observations.remove(id); removed.add(id) }
        } else if (action <= 7) {
          const [a, b] = r.shuffle(devices); a!.store.mergeFrom(b!.store)
        } else if (action === 8) {
          const [a, b] = r.shuffle(devices); partialMerge(a!.store, b!.store, () => r.chance(0.6), { rowPrefix: true })
        } else advance(r.pick([0, 1, 10, 500]))
      }
      const stores = devices.map(d => d.store)
      fullSync(stores)
      const rows = await Promise.all(stores.map(s => dumpRows(s)))
      for (const other of rows.slice(1)) expect(other).toEqual(rows[0])
      for (const id of removed) for (const d of devices) expect(await d.domain.observations.status(id)).toBe('removed')

      const ids = (await stores[0]!.list('observation')).filter(o => o.kind === 'run').map(o => o.id)
      for (const id of ids) {
        outcomes.runsChecked++
        if ((await seriesState(devices[0]!, id)) !== 'ok') outcomes.mismatchAfterSync++
        const n = await hrState(devices[0]!, id)
        if (typeof n === 'number' && n < (best.get(id) ?? 0)) outcomes.lostFinerTrace++
        // Views agree on every device.
        const states = await Promise.all(devices.map(d => hrState(d, id)))
        expect(new Set(states).size).toBe(1)
      }
      // Healing: one more import of every batch from one device, then a sync, leaves no unreadable series.
      for (const batch of batches) await importBatch(devices[0]!.domain, batch, settings)
      fullSync(stores)
      for (const id of ids) expect(await seriesState(devices[1]!, id), `series of ${id} still unreadable`).toBe('ok')
    })
    console.log('concurrent import outcomes', outcomes)
  }, timeout)
})
