import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import { finalizeRun, type RunBatch, type RunRecord } from '../../src/running/batch.ts'
import { importBatch, readRun, restingDaysOf, rollingRestingHr, runPayloadOf } from '../../src/running/import.ts'
import { zoneBounds } from '../../src/running/metrics.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const start = Date.parse('2026-12-01T12:00:00Z')
const trace = (n: number, step = 5, bpm = 150) => Array.from({ length: n }, (_, i) => ({ t: i * step, bpm }))
const record = (over: Partial<RunRecord> = {}): RunRecord => ({
  sourceKey: 'hae:abc', origin: 'hae', start, end: start + 1800_000, day: '2026-12-01', seconds: 1800,
  miles: 3, traces: { hr: trace(360), recovery: [{ t: 60, bpm: 130 }] }, ...over,
})
const batch = (runs: RunRecord[], restingDays: RunBatch['restingDays'] = []): RunBatch => ({ runs, restingDays, ignored: 0 })

const restingDays = async (D: Awaited<ReturnType<typeof setup>>['A']) => (await restingDaysOf(D)).map(d => d.rhr)

function setup() {
  const pair = createMemoryPair()
  const ids = createIdFactory(new Uint8Array(32).fill(9))
  let n = 0
  const make = (store: typeof pair.a, tag: string) => createDomain({ store, ids, newId: () => `${tag}${++n}`.padEnd(22, '_') })
  return { ...pair, A: make(pair.a, 'a'), B: make(pair.b, 'b') }
}

describe('finalizeRun', () => {
  it('derives average and maximum heart rate from the trace when the source gave none', () => {
    const r = finalizeRun(record({ traces: { hr: [{ t: 0, bpm: 100 }, { t: 10, bpm: 200 }, { t: 30, bpm: 150 }], recovery: [] } }))
    expect(r.max).toBe(200)
    expect(r.avg).toBeCloseTo((100 * 10 + 200 * 20) / 30, 6)
  })
  it('keeps values the source did give', () => {
    const r = finalizeRun(record({ avg: 140, max: 170 }))
    expect([r.avg, r.max]).toEqual([140, 170])
  })
  it('does not let readings from outside the run change the average or maximum', () => {
    const r = finalizeRun(record({ traces: { hr: [{ t: -30, bpm: 250 }, { t: 0, bpm: 100 }, { t: 10, bpm: 100 }, { t: 1799, bpm: 100 }, { t: 1900, bpm: 250 }], recovery: [] } }))
    expect(r.max).toBe(100)
    expect(r.avg).toBeCloseTo(100, 6)
  })
  it('records wall-clock seconds from start and end', () => {
    expect(finalizeRun(record({ seconds: 1768 })).elapsed).toBe(1800)
  })
})

describe('rollingRestingHr', () => {
  const days = [{ day: '2026-11-20', rhr: 80 }, { day: '2026-11-25', rhr: 50 }, { day: '2026-11-30', rhr: 54 }, { day: '2026-12-02', rhr: 99 }]
  it('averages the seven days up to the day itself, and nothing from before or after', () => {
    expect(rollingRestingHr(days, '2026-12-01')).toBe(52)
    expect(rollingRestingHr(days, '2026-11-19')).toBeUndefined()
    expect(rollingRestingHr(days, '2026-11-26')).toBe(65)
    expect(rollingRestingHr(days, '2026-11-28')).toBe(50)
  })
})

describe('importing a batch', () => {
  it('keeps the longer recovery trace whichever file brings it', async () => {
    const { A } = setup()
    const rec = (n: number) => Array.from({ length: n }, (_, i) => ({ t: 30 * (i + 1), bpm: 140 - i }))
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: rec(4) } })]), settings)
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: rec(1) } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    expect((await readRun(A, id))!.facts.recovery).toHaveLength(4)
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: rec(6) } })]), settings)
    expect((await readRun(A, id))!.facts.recovery).toHaveLength(6)
  })

  it('stores the run, its traces and a snapshot of the zone bounds', async () => {
    const { A } = setup()
    const summary = await importBatch(A, batch([record()], [{ day: '2026-11-30', rhr: 50, t: start - 86_400_000 }]), settings)
    expect(summary).toMatchObject({ added: 1, updated: 0, hidden: 0, restingDays: 1, ignored: 0 })
    const [obs] = await A.observations.list('running')
    const run = (await A.observations.list('running')).find(o => o.kind === 'run')!
    void obs
    expect(run).toMatchObject({ day: '2026-12-01', source: 'hae' })
    const read = (await readRun(A, run.id))!
    expect(read.facts).toMatchObject({ seconds: 1800, elapsed: 1800 })
    expect(read.facts.hr).toHaveLength(360)
    expect(read.facts.recovery).toEqual([{ t: 60, bpm: 130 }])
    expect(read.annotations.bounds).toEqual(zoneBounds(189, 50))
  })

  it('is a no-op when the same file is imported again', async () => {
    const { A } = setup()
    await importBatch(A, batch([record()]), settings)
    const again = await importBatch(A, batch([record()]), settings)
    expect(again).toMatchObject({ added: 0, updated: 1 })
    expect((await A.observations.list('running')).filter(o => o.kind === 'run')).toHaveLength(1)
  })

  it('keeps a longer trace when a shorter one arrives, and replaces a shorter one with a longer one', async () => {
    const { A } = setup()
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: [] } })]), settings)
    await importBatch(A, batch([record({ traces: { hr: trace(10), recovery: [] } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    expect((await readRun(A, id))!.facts.hr).toHaveLength(360)
    await importBatch(A, batch([record({ traces: { hr: trace(400), recovery: [] } })]), settings)
    expect((await readRun(A, id))!.facts.hr).toHaveLength(400)
  })

  it('repairs Apple workout coverage on re-import even when the improved trace has fewer readings', async () => {
    const { A } = setup()
    const sparse = record({ origin: 'apple', sourceKey: 'apple:example', traces: { hr: trace(401, 1), recovery: [] } })
    const full = { ...sparse, traces: { hr: trace(181, 10), recovery: [] } }
    await importBatch(A, batch([sparse]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    await A.annotations.set(id, 'mph', 4.2)
    expect(await importBatch(A, batch([full]), settings)).toMatchObject({ added: 0, updated: 1 })
    await importBatch(A, batch([sparse]), settings)
    const saved = (await readRun(A, id))!
    expect(saved.facts.hr).toEqual(full.traces.hr)
    expect(saved.annotations.mph).toBe(4.2)
  })

  it('does not let per-minute readings replace a finer trace of equal or lower count, but a finer trace replaces per-minute ones', async () => {
    const { A } = setup()
    await importBatch(A, batch([record({ traces: { hr: trace(30, 60), recovery: [] }, minuteBuckets: true })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    await importBatch(A, batch([record({ traces: { hr: trace(360, 5), recovery: [] } })]), settings)
    expect((await readRun(A, id))!.facts.hr).toHaveLength(360)
    expect((await readRun(A, id))!.facts.minuteBuckets).toBeFalsy()
    await importBatch(A, batch([record({ traces: { hr: trace(30, 60), recovery: [] }, minuteBuckets: true })]), settings)
    expect((await readRun(A, id))!.facts.hr).toHaveLength(360)
  })

  it('keeps old values the new file does not mention and takes new values it does', async () => {
    const { A } = setup()
    await importBatch(A, batch([record({ miles: 3, energy: 300 })]), settings)
    await importBatch(A, batch([record({ miles: 3.2, energy: undefined })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    expect(runPayloadOf((await A.observations.get(id))!)).toMatchObject({ miles: 3.2, energy: 300 })
  })

  it('keeps the user’s notes and treadmill settings through a re-import', async () => {
    const { A } = setup()
    await importBatch(A, batch([record()]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    await A.annotations.set(id, 'mph', 6)
    await A.annotations.set(id, 'notes', 'felt good')
    await importBatch(A, batch([record()]), settings)
    expect(await A.annotations.list(id)).toMatchObject({ mph: 6, notes: 'felt good' })
  })

  it('keeps the zone bounds it first saw even after the settings change', async () => {
    const { A } = setup()
    await importBatch(A, batch([record()]), settings)
    await importBatch(A, batch([record()]), { ...settings, maxHr: 200 })
    const id = (await A.observations.list('running'))[0]!.id
    expect((await A.annotations.list(id)).bounds).toEqual(zoneBounds(189, 59))
  })

  it('leaves a run the user removed removed, and says so', async () => {
    const { A } = setup()
    await importBatch(A, batch([record()]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    await A.observations.remove(id)
    const again = await importBatch(A, batch([record()]), settings)
    expect(again).toMatchObject({ added: 0, updated: 0, hidden: 1 })
    expect(await A.observations.list('running')).toEqual([])
  })

  it('keeps every resting reading but reads the newest of each day', async () => {
    const { A } = setup()
    await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 52, t: 2000 }]), settings)
    await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 61, t: 1000 }]), settings)
    expect(await restingDaysOf(A)).toEqual([{ day: '2026-12-01', rhr: 52, t: 2000 }])
    await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 49, t: 3000 }]), settings)
    expect(await restingDays(A)).toEqual([49])
  })

  it('reads the newest resting reading even when the other device stored an older one later', async () => {
    const { A, B, sync, pause } = setup()
    await importBatch(B, batch([], [{ day: '2026-12-01', rhr: 49, t: 3000 }]), settings)
    await pause(10)
    await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 61, t: 1000 }]), settings)
    await sync()
    expect(await restingDaysOf(A)).toEqual(await restingDaysOf(B))
    expect((await restingDaysOf(A))[0]!.rhr).toBe(49)
  })

  it('does not bring back a resting reading the user removed', async () => {
    const { A } = setup()
    await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 52, t: 2000 }]), settings)
    await A.observations.remove((await A.observations.list('running'))[0]!.id)
    const again = await importBatch(A, batch([], [{ day: '2026-12-01', rhr: 52, t: 2000 }]), settings)
    expect(again.restingDays).toBe(0)
    expect(await A.observations.list('running')).toEqual([])
  })

  it('keeps a finer trace when only part of it has synced and a coarser import arrives', async () => {
    const { A, a } = setup()
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: [] } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    const ids = createIdFactory(new Uint8Array(32).fill(9))
    await a.softDelete('seriesChunk', ids.chunk(id, 0)) // the chunk has not arrived yet
    await importBatch(A, batch([record({ traces: { hr: trace(30, 60, 120), recovery: [] }, minuteBuckets: true })]), settings)
    await a.restore('seriesChunk', ids.chunk(id, 0))
    const read = (await readRun(A, id))!
    expect(read.facts.hr).toHaveLength(360)
    expect(read.facts.minuteBuckets).toBeFalsy()
    expect(read.payload).toMatchObject({ avg: 150, max: 150 })
  })

  it('rewrites a series whose chunks are all there but do not match its digest, instead of leaving it unreadable', async () => {
    const { A, a } = setup()
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: [] } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    await a.upsert('observation', { id, seriesDigest: 'not-the-digest' })
    expect((await readRun(A, id))!.facts.hr).toHaveLength(0)
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: [] } })]), settings)
    expect((await readRun(A, id))!.facts.hr).toHaveLength(360)
  })

  it('keeps average and maximum in step with the trace that was kept', async () => {
    const { A } = setup()
    await importBatch(A, batch([record({ traces: { hr: trace(360, 5, 150), recovery: [] } })]), settings)
    await importBatch(A, batch([record({ traces: { hr: trace(100, 5, 120), recovery: [] } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    expect(runPayloadOf((await A.observations.get(id))!)).toMatchObject({ avg: 150, max: 150 })
  })

  it('replaces a recovery trace with an equally long one from the new file', async () => {
    const { A } = setup()
    const rec = (bpm: number) => [{ t: 60, bpm }, { t: 120, bpm: bpm - 10 }]
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: rec(140) } })]), settings)
    await importBatch(A, batch([record({ traces: { hr: trace(360), recovery: rec(130) } })]), settings)
    const id = (await A.observations.list('running'))[0]!.id
    expect((await readRun(A, id))!.facts.recovery[0]!.bpm).toBe(130)
  })

  it('gives two devices that import the same file offline one run, identical after sync', async () => {
    const { A, B, sync } = setup()
    await importBatch(A, batch([record()], [{ day: '2026-11-30', rhr: 50, t: 1 }]), settings)
    await importBatch(B, batch([record()], [{ day: '2026-11-30', rhr: 50, t: 1 }]), settings)
    await sync()
    for (const D of [A, B]) {
      const runs = (await D.observations.list('running')).filter(o => o.kind === 'run')
      expect(runs).toHaveLength(1)
      expect((await readRun(D, runs[0]!.id))!.facts.hr).toHaveLength(360)
    }
  })

  it('reports progress after each run, ending at the total', async () => {
    const { A } = setup()
    const seen: [number, number][] = []
    const runs = [1, 2, 3].map(n => record({ sourceKey: 'hae:p' + n, day: '2026-12-0' + n }))
    await importBatch(A, batch(runs), settings, (done, total) => seen.push([done, total]))
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]])
  })
})
