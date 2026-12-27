import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import type { Store } from '../../src/store.ts'
import type { RunRecord } from '../../src/running/batch.ts'
import { importBatch, readRun } from '../../src/running/import.ts'
import { overlayOf, setOverlay } from '../../src/running/overlay.ts'
import { applyTemplate, eightWeekRebuild } from '../../src/running/plan.ts'
import type { Devices } from './domain-sync-suite.ts'

const secret = new Uint8Array(32).fill(7)
const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const start = Date.parse('2026-12-01T12:00:00Z')
const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  sourceKey: 'hae:abc', origin: 'hae', start, end: start + 1800_000, day: '2026-12-01', seconds: 1800, miles: 3,
  traces: { hr: Array.from({ length: 360 }, (_, i) => ({ t: i * 5, bpm: 150 })), recovery: [{ t: 60, bpm: 130 }] }, ...over,
})

/** The running pack on two devices that sync: imports, overlays and plans must converge, not duplicate. */
export function runRunningSyncSuite(name: string, makeDevices: () => Promise<Devices>) {
  describe(`Running pack after sync: ${name}`, () => {
    async function setup() {
      const devices = await makeDevices()
      const make = (store: Store) => createDomain({ store, ids: createIdFactory(secret) })
      return { ...devices, A: make(devices.a), B: make(devices.b) }
    }

    it('turns the same file imported on two devices into one run with its full trace', async () => {
      const { A, B, sync } = await setup()
      const batch = { ignored: 0, restingDays: [{ day: '2026-11-30', rhr: 50, t: 1 }], runs: [run()] }
      await importBatch(A, batch, settings)
      await importBatch(B, batch, settings)
      await sync()
      for (const D of [A, B]) {
        const runs = (await D.observations.list('running')).filter(o => o.kind === 'run')
        expect(runs).toHaveLength(1)
        const read = (await readRun(D, runs[0]!.id))!
        expect(read.facts.hr).toHaveLength(360)
        expect(read.facts.recovery).toEqual([{ t: 60, bpm: 130 }])
        expect((await D.observations.list('running')).filter(o => o.kind === 'resting-hr')).toHaveLength(1)
      }
    })

    it('keeps the treadmill settings typed on one device and the notes typed on the other', async () => {
      const { A, B, sync } = await setup()
      await importBatch(A, { ignored: 0, restingDays: [], runs: [run()] }, settings)
      await sync()
      const id = (await A.observations.list('running'))[0]!.id
      await setOverlay(A, id, { mph: 6, incline: 1 })
      await setOverlay(B, id, { notes: 'windy', lift: 'upper' })
      await sync()
      for (const D of [A, B]) expect(await overlayOf(D, id)).toEqual({ mph: 6, incline: 1, notes: 'windy', lift: 'upper' })
    })

    it('does not bring back a run one device removed when the other imports the file again', async () => {
      const { A, B, sync } = await setup()
      await importBatch(A, { ignored: 0, restingDays: [], runs: [run()] }, settings)
      await sync()
      const id = (await A.observations.list('running'))[0]!.id
      await A.observations.remove(id)
      await sync()
      expect(await importBatch(B, { ignored: 0, restingDays: [], runs: [run()] }, settings)).toMatchObject({ hidden: 1 })
      await sync()
      expect(await A.observations.list('running')).toEqual([])
    })

    it('keeps a removed run removed when the other device imports the same file before it ever synced', async () => {
      const { A, B, sync, pause } = await setup()
      await importBatch(A, { ignored: 0, restingDays: [], runs: [run()] }, settings)
      await A.observations.remove((await A.observations.list('running'))[0]!.id)
      await pause(10)
      await importBatch(B, { ignored: 0, restingDays: [], runs: [run()] }, settings)
      await sync()
      expect(await A.observations.list('running')).toEqual([])
      expect(await B.observations.list('running')).toEqual([])
    })

    it('gives both devices one plan with one copy of every session when each applies the template offline', async () => {
      const { A, B, sync } = await setup()
      const input = { goalId: 'g'.padEnd(21, '_') + 'A', template: eightWeekRebuild, startDay: '2026-12-01' }
      const planA = await applyTemplate(A, input)
      const planB = await applyTemplate(B, input)
      await sync()
      expect(planB).toBe(planA)
      for (const D of [A, B]) expect(await D.slots.list(planA)).toHaveLength(32)
    })
  })
}
