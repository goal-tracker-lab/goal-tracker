import { describe, expect, it } from 'vitest'
import { cloneStore, domainView, dumpCells, dumpRows, forSeeds, fullSync, makeDevices, rng } from './kit.ts'
import { randomStep, seedState, settingKeys, type History } from './ops.ts'

const timeout = 600_000

describe('fuzz: convergence of random domain operations', () => {
  it('Sync_RandomOpsOnTwoOrThreeDevices_ConvergesRowsAndViews', async () => {
    const totals: Record<string, number> = {}
    let mismatches = 0
    await forSeeds('convergence', async seed => {
      const r = rng(seed)
      const { devices, advance } = makeDevices(r, r.pick([2, 3, 3]))
      const history: History = { removed: new Set(), restored: new Set(), counts: totals }
      const log: string[] = []
      await seedState(r, devices)
      const steps = r.int(30, 80)
      for (let i = 0; i < steps; i++) await randomStep(r, devices, advance, history, log)

      // Commutativity: merging the diverged replicas in two different orders gives identical cells.
      const stores = devices.map(d => d.store)
      const orderA = r.shuffle(stores.map((_, i) => i))
      const orderB = r.shuffle(stores.map((_, i) => i))
      const viaA = cloneStore(stores[orderA[0]!]!, 'x', () => 0)
      for (const i of orderA.slice(1)) viaA.mergeFrom(stores[i]!)
      const viaB = cloneStore(stores[orderB[0]!]!, 'x', () => 0)
      for (const i of orderB.slice(1)) viaB.mergeFrom(stores[i]!)
      expect(dumpCells(viaB), `merge order ${orderA} vs ${orderB}`).toEqual(dumpCells(viaA))

      fullSync(stores)
      const rows = await Promise.all(stores.map(s => dumpRows(s)))
      for (const other of rows.slice(1)) expect(other).toEqual(rows[0])
      expect(dumpCells(stores[0]!)).toEqual(dumpCells(viaA))

      const views = await Promise.all(devices.map(d => domainView(d.domain, d.store, settingKeys)))
      for (const other of views.slice(1)) expect(other).toEqual(views[0])

      // Idempotence: syncing again changes nothing.
      fullSync(stores)
      expect(await dumpRows(stores[0]!)).toEqual(rows[0])

      // A removed observation that nobody restored stays removed, whatever was imported later.
      for (const id of history.removed) {
        if (history.restored.has(id)) continue
        expect((await stores[0]!.get('observation', id, { includeDeleted: true }))?.isDeleted, `observation ${id} came back; log ${log.join(',')}`).toBe(true)
      }

      // One run per slot and one slot per run, consistently from both ends.
      const view = views[0]!
      const owners = new Map<string, string>()
      for (const [, slots] of Object.entries(view.slots)) for (const s of slots as { id: string; run?: string }[]) {
        if (!s.run) continue
        expect(owners.has(s.run), `run ${s.run} is the effective run of two slots`).toBe(false)
        owners.set(s.run, s.id)
      }
      for (const o of view.observations) if (o.slot) expect(owners.get(o.id)).toBe(o.slot)
      mismatches += view.observations.filter(o => typeof o.series === 'string' && o.series.includes('Mismatch')).length
    })
    console.log('op counts', totals, 'series mismatches after convergence', mismatches)
  }, timeout)
})
