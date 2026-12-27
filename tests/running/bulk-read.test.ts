import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { MemoryStore } from '../../src/memory-store.ts'
import type { ListOptions, ReadOptions, Store } from '../../src/store.ts'
import { importBatch } from '../../src/running/import.ts'
import { loadRunObservations } from '../../src/running/goals.ts'
import { setOverlay } from '../../src/running/overlay.ts'
import type { RunRecord } from '../../src/running/batch.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const record = (n: number): RunRecord => {
  const day = new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)
  const start = Date.parse(day + 'T12:00:00Z')
  return { sourceKey: 'hae:' + n, origin: 'hae', start, end: start + 1800_000, day, seconds: 1800, miles: 3 + (n % 5) / 10,
    traces: { hr: Array.from({ length: 120 }, (_, i) => ({ t: i * 15, bpm: 140 + ((i + n) % 20) })), recovery: [{ t: 60, bpm: 125 }] } }
}

/** A store that counts how often it is asked to read. */
function counting(inner: Store) {
  const counts = { reads: 0 }
  const store: Store = {
    upsert: (t, r) => inner.upsert(t, r), softDelete: (t, i) => inner.softDelete(t, i), restore: (t, i) => inner.restore(t, i),
    get: (t: never, id: string, o?: ReadOptions) => { counts.reads++; return inner.get(t, id, o) },
    list: (t: never, o?: ListOptions) => { counts.reads++; return inner.list(t, o) },
    subscribe: l => inner.subscribe(l), batch: w => inner.batch(w),
  }
  return { store, counts }
}

describe('reading all runs', () => {
  it('asks the store a fixed number of questions however many runs there are, and gives the same answer as reading one by one', async () => {
    const { store, counts } = counting(new MemoryStore('a', () => 1_000_000))
    const domain = createDomain({ store, ids: createIdFactory(new Uint8Array(32).fill(2)) })
    await importBatch(domain, { ignored: 0, restingDays: [{ day: '2026-01-02', rhr: 55, t: 5 }], runs: Array.from({ length: 60 }, (_, n) => record(n)) }, settings)
    const some = (await domain.observations.list('running')).find(o => o.kind === 'run')!
    await setOverlay(domain, some.id, { miles: 9 })
    counts.reads = 0
    const all = await loadRunObservations(domain, settings)
    expect(all.length).toBe(61)
    expect(counts.reads).toBeLessThanOrEqual(12)
    // The same numbers as the plain per-run path (a domain that cannot take the shortcut).
    const slow = await loadRunObservations({ ...domain, snapshot: undefined } as never, settings)
    expect(JSON.stringify(all)).toBe(JSON.stringify(slow))
    expect((all.find(o => o.id === some.id)!.payload as { derived: { miles: number } }).derived.miles).toBe(9)
  })
})
