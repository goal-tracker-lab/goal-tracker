import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import { attachManualLog, logManualRun, overlayOf, setOverlay } from '../../src/running/overlay.ts'
import { importBatch } from '../../src/running/import.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const start = Date.parse('2026-12-01T12:00:00Z')

async function setup() {
  const pair = createMemoryPair()
  const ids = createIdFactory(new Uint8Array(32).fill(4))
  let n = 0
  const A = createDomain({ store: pair.a, ids, newId: () => `n${++n}`.padEnd(22, '_') })
  await importBatch(A, { ignored: 0, restingDays: [], runs: [{
    sourceKey: 'hae:1', origin: 'hae', start, end: start + 1800_000, day: '2026-12-01', seconds: 1800, traces: { hr: [], recovery: [] },
  }] }, settings)
  const runId = (await A.observations.list('running'))[0]!.id
  return { ...pair, A, runId }
}

describe('overlay', () => {
  it('stores each field as its own annotation and reads them back with a default lift', async () => {
    const { A, runId } = await setup()
    expect(await overlayOf(A, runId)).toEqual({ lift: 'unknown', notes: '' })
    await setOverlay(A, runId, { mph: 6, incline: 1, lift: 'upper', notes: 'easy' })
    expect(await overlayOf(A, runId)).toEqual({ mph: 6, incline: 1, lift: 'upper', notes: 'easy' })
    expect(await A.annotations.list(runId)).toMatchObject({ mph: 6, incline: 1 })
  })
  it('clears a field when it is set to undefined', async () => {
    const { A, runId } = await setup()
    await setOverlay(A, runId, { mph: 6, incline: 1 })
    await setOverlay(A, runId, { mph: undefined })
    expect(await overlayOf(A, runId)).toEqual({ incline: 1, lift: 'unknown', notes: '' })
  })
  it('rejects values outside what a treadmill can do', async () => {
    const { A, runId } = await setup()
    await expect(setOverlay(A, runId, { mph: 0 })).rejects.toThrow(/mph/)
    await expect(setOverlay(A, runId, { mph: 31 })).rejects.toThrow(/mph/)
    await expect(setOverlay(A, runId, { incline: 51 })).rejects.toThrow(/incline/)
    await expect(setOverlay(A, runId, { lift: 'sideways' as never })).rejects.toThrow(/lift/)
    await expect(setOverlay(A, runId, { notes: 'x'.repeat(2001) })).rejects.toThrow(/notes/)
    expect(await overlayOf(A, runId)).toEqual({ lift: 'unknown', notes: '' })
  })
  it('needs the steady window as a pair, with the end after the start', async () => {
    const { A, runId } = await setup()
    await expect(setOverlay(A, runId, { steadyFrom: 300 })).rejects.toThrow(/steady/)
    await expect(setOverlay(A, runId, { steadyFrom: 900, steadyTo: 300 })).rejects.toThrow(/steady/)
    await setOverlay(A, runId, { steadyFrom: 300, steadyTo: 1500 })
    await expect(setOverlay(A, runId, { steadyTo: undefined })).rejects.toThrow(/steady/)
    await setOverlay(A, runId, { steadyFrom: undefined, steadyTo: undefined })
    expect(await overlayOf(A, runId)).toEqual({ lift: 'unknown', notes: '' })
  })
  it('merges edits to different fields made on two devices', async () => {
    const { A, runId, a, b, sync } = await setup()
    await sync()
    const ids = createIdFactory(new Uint8Array(32).fill(4))
    const B = createDomain({ store: b, ids })
    await setOverlay(A, runId, { mph: 6 })
    await setOverlay(B, runId, { incline: 2 })
    await sync()
    void a
    expect(await overlayOf(A, runId)).toMatchObject({ mph: 6, incline: 2 })
    expect(await overlayOf(B, runId)).toMatchObject({ mph: 6, incline: 2 })
  })
})

describe('manual treadmill logs', () => {
  const log = (A: Awaited<ReturnType<typeof setup>>['A'], key: string, overlay = {}) =>
    logManualRun(A, { key, day: '2026-12-01', seconds: 1800, overlay: { mph: 6, incline: 1, notes: 'manual note', ...overlay } })

  it('is created once per key and carries its treadmill data', async () => {
    const { A } = await setup()
    const id = await log(A, 'm1')
    expect(await log(A, 'm1')).toBe(id)
    expect(await overlayOf(A, id)).toMatchObject({ mph: 6, incline: 1, notes: 'manual note' })
    expect((await A.observations.get(id))).toMatchObject({ source: 'manual', day: '2026-12-01' })
  })
  it('merges into an imported run: the run’s own values win, notes are joined, the link moves, the log disappears', async () => {
    const { A, runId } = await setup()
    await setOverlay(A, runId, { mph: 5.5, notes: 'from watch', lift: 'lower' })
    const logId = await log(A, 'm1', { lift: 'upper' })
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    await A.links.link(slot, logId)
    await attachManualLog(A, runId, logId)
    expect(await overlayOf(A, runId)).toEqual({ mph: 5.5, incline: 1, lift: 'lower', notes: 'from watch\nmanual note' })
    expect(await A.observations.status(logId)).toBe('removed')
    expect(await A.links.effectiveRun(slot)).toBe(runId)
  })
  describe('the distance typed on a hand log', () => {
    const logWithMiles = (A: Awaited<ReturnType<typeof setup>>['A'], miles: number, overlay = {}) =>
      logManualRun(A, { key: 'mi', day: '2026-12-01', seconds: 1800, miles, overlay: { mph: 6, incline: 1, ...overlay } })
    it('is carried to the run as its distance override when nobody set one', async () => {
      const { A, runId } = await setup()
      await attachManualLog(A, runId, await logWithMiles(A, 3.2))
      expect((await overlayOf(A, runId)).miles).toBe(3.2)
    })
    it('does not replace a distance override the run already has', async () => {
      const { A, runId } = await setup()
      await setOverlay(A, runId, { miles: 3 })
      await attachManualLog(A, runId, await logWithMiles(A, 3.2))
      expect((await overlayOf(A, runId)).miles).toBe(3)
    })
    it('gives way to an override set on the log itself, which is the later correction', async () => {
      const { A, runId } = await setup()
      await attachManualLog(A, runId, await logWithMiles(A, 3.2, { miles: 3.1 }))
      expect((await overlayOf(A, runId)).miles).toBe(3.1)
    })
    it('adds nothing when the log has no distance', async () => {
      const { A, runId } = await setup()
      await attachManualLog(A, runId, await log(A, 'none'))
      expect((await overlayOf(A, runId)).miles).toBeUndefined()
    })
  })
  it('keeps the run’s existing link instead of replacing it with the log’s', async () => {
    const { A, runId } = await setup()
    const logId = await log(A, 'm1')
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const s1 = await A.slots.add(plan, { title: 's1' })
    const s2 = await A.slots.add(plan, { title: 's2' })
    await A.links.link(s1, runId)
    await A.links.link(s2, logId)
    await attachManualLog(A, runId, logId)
    expect(await A.links.effectiveRun(s1)).toBe(runId)
    expect(await A.links.effectiveRun(s2)).toBeUndefined()
  })
  it('can be retried after a failure part-way without losing the slot or doubling the notes', async () => {
    const { A, runId } = await setup()
    await setOverlay(A, runId, { notes: 'from watch' })
    const logId = await log(A, 'm1')
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    await A.links.link(slot, logId)
    let failures = 1
    const flaky = { ...A, observations: { ...A.observations, remove: async (id: string) => { if (failures-- > 0) throw new Error('disk full'); return A.observations.remove(id) } } } as typeof A
    await expect(attachManualLog(flaky, runId, logId)).rejects.toThrow('disk full')
    expect(await A.links.effectiveRun(slot)).toBeDefined()
    await attachManualLog(flaky, runId, logId)
    expect((await overlayOf(A, runId)).notes).toBe('from watch\nmanual note')
    expect(await A.links.effectiveRun(slot)).toBe(runId)
    expect(await A.observations.status(logId)).toBe('removed')
  })
  it('keeps the log when moving its slot link fails, so the attach can be retried', async () => {
    const { A, runId } = await setup()
    const logId = await log(A, 'm1')
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    await A.links.link(slot, logId)
    let failures = 1
    const flaky = { ...A, links: { ...A.links, link: async (s: string, o: string) => { if (failures-- > 0) throw new Error('offline'); return A.links.link(s, o) } } } as typeof A
    await expect(attachManualLog(flaky, runId, logId)).rejects.toThrow('offline')
    expect(await A.observations.status(logId)).toBe('live')
    await attachManualLog(flaky, runId, logId)
    expect(await A.links.effectiveRun(slot)).toBe(runId)
  })
  it('refuses to attach a log that is not manual, a target that is manual, or a log with no treadmill data', async () => {
    const { A, runId } = await setup()
    const m1 = await log(A, 'm1')
    const m2 = await log(A, 'm2')
    await expect(attachManualLog(A, m1, m2)).rejects.toThrow(/imported run/)
    await expect(attachManualLog(A, runId, runId)).rejects.toThrow(/manual/)
    const empty = await logManualRun(A, { key: 'm3', day: '2026-12-01', seconds: 600, overlay: {} })
    await expect(attachManualLog(A, runId, empty)).rejects.toThrow(/no treadmill data/)
  })
})
