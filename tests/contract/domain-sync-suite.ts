import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import type { Store } from '../../src/store.ts'

/** Two devices that stay apart until sync() is called. */
export interface Devices { a: Store; b: Store; sync(): Promise<void>; pause(ms: number): Promise<void> }

const secret = new Uint8Array(32).fill(7)
/** Canonical 22-character ids, so the same tests can run against Evolu, which rejects anything else. */
const canonical = (tag: string, n: number) => `${tag}${n}`.padEnd(21, '_') + 'A'

const obs = (sourceKey: string) => ({
  domain: 'running', kind: 'run', sourceKey, occurredAt: '2026-12-01T07:00:00Z', day: '2026-12-01', source: 'test', payload: { km: 5 },
})

/**
 * Rules that must still hold after two devices edit the same data offline and then sync. Run against
 * every Store implementation, so a difference in merge behaviour shows up here.
 */
export function runDomainSyncSuite(name: string, makeDevices: () => Promise<Devices>) {
  describe(`Domain after sync: ${name}`, () => {
    async function setup(options: { chunkSize?: number } = {}) {
      const devices = await makeDevices()
      let n = 0
      const make = (store: Store, tag: string) =>
        createDomain({ store, ids: createIdFactory(secret), newId: () => canonical(tag, ++n) }, options)
      return { ...devices, A: make(devices.a, 'a'), B: make(devices.b, 'b') }
    }

    it('lets a later annotation beat an earlier clear from the other device', async () => {
      const { A, B, sync, pause } = await setup()
      const run = await A.observations.import(obs('k1'))
      await A.annotations.set(run, 'rpe', 6)
      await sync()
      await B.annotations.clear(run, 'rpe')
      await pause(10)
      await A.annotations.set(run, 'rpe', 8)
      await sync()
      expect(await A.annotations.list(run)).toEqual({ rpe: 8 })
      expect(await B.annotations.list(run)).toEqual({ rpe: 8 })
    })

    it('lets a later link beat an earlier unlink from the other device', async () => {
      const { A, B, sync, pause } = await setup()
      const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
      const slot = await A.slots.add(plan, { title: 's' })
      const run = await A.observations.import(obs('k1'))
      await A.links.link(slot, run)
      await sync()
      await B.links.unlink(slot, run)
      await pause(10)
      await A.links.link(slot, run)
      await sync()
      expect(await A.links.effectiveRun(slot)).toBe(run)
      expect(await B.links.effectiveRun(slot)).toBe(run)
    })

    it('reads a series back in full after another device shortened it and this one rewrote it', async () => {
      const { A, B, sync, pause } = await setup({ chunkSize: 4 })
      const run = await A.observations.import(obs('k1'))
      const long = Uint8Array.from({ length: 12 }, (_, i) => i + 1)
      await A.observations.setSeries(run, long)
      await sync()
      await B.observations.setSeries(run, new Uint8Array([9, 9, 9]))
      await pause(10)
      const again = Uint8Array.from({ length: 12 }, (_, i) => 100 + i)
      await A.observations.setSeries(run, again)
      await sync()
      expect(await A.observations.getSeries(run)).toEqual(again)
      expect(await B.observations.getSeries(run)).toEqual(again)
    })

    it('gives a run to only one slot when two devices link it to different slots offline', async () => {
      const { A, B, sync, pause } = await setup()
      const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
      const s1 = await A.slots.add(plan, { title: 's1' })
      const s2 = await A.slots.add(plan, { title: 's2' })
      const run = await A.observations.import(obs('k1'))
      await sync()
      await A.links.link(s1, run)
      await pause(10)
      await B.links.link(s2, run)
      await sync()
      for (const D of [A, B]) {
        expect(await D.links.effectiveRun(s1)).toBeUndefined()
        expect(await D.links.effectiveRun(s2)).toBe(run)
      }
    })

    it('leaves the slot empty when the winning link is removed after a conflict', async () => {
      const { A, B, sync, pause } = await setup()
      const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
      const slot = await A.slots.add(plan, { title: 's' })
      const r1 = await A.observations.import(obs('k1'))
      const r2 = await A.observations.import(obs('k2'))
      await sync()
      await A.links.link(slot, r1)
      await pause(10)
      await B.links.link(slot, r2)
      await sync()
      await A.links.unlink(slot, r2)
      await sync()
      expect(await A.links.effectiveRun(slot)).toBeUndefined()
      expect(await B.links.effectiveRun(slot)).toBeUndefined()
    })

    it('reports a newer updatedAt after a later write to the same row', async () => {
      const { a, pause } = await setup()
      await a.upsert('goal', { id: canonical('g', 1), title: 'x' })
      const first = (await a.get('goal', canonical('g', 1)))!.updatedAt
      await pause(20)
      await a.upsert('goal', { id: canonical('g', 1), title: 'y' })
      expect((await a.get('goal', canonical('g', 1)))!.updatedAt).toBeGreaterThan(first)
    })
  })
}
