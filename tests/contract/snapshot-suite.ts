import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { exportSnapshot, importSnapshot, parseSnapshot, serializeSnapshot } from '../../src/backup/snapshot.ts'
import { tableNames } from '../../src/schema.ts'
import type { Store } from '../../src/store.ts'

const canonical = (n: number) => `s${n}`.padEnd(21, '_') + 'A'
const everything = async (store: Store) => JSON.stringify(await Promise.all(tableNames.map(async t =>
  (await store.list(t, { includeDeleted: true })).map(({ updatedAt: _u, ...r }) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, v instanceof Uint8Array ? Array.from(v) : v])))
    .sort((a, b) => String(a.id).localeCompare(String(b.id))))))

/** A snapshot taken from one Store restores into another, including binary series and deleted rows. */
export function runSnapshotSuite(name: string, makeStores: () => Promise<{ from: Store; to: Store }>) {
  describe(`Snapshot: ${name}`, () => {
    it('restores a populated store into an empty one through text', async () => {
      const { from, to } = await makeStores()
      let n = 0
      const domain = createDomain({ store: from, ids: createIdFactory(new Uint8Array(32).fill(3)), newId: () => canonical(++n) })
      const goal = await domain.goals.create({ domain: 'running', title: 'Run', metricKey: 'run.miles', direction: 'increase', target: 6, unit: 'mi', startDay: '2026-12-01' })
      const run = await domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'k', occurredAt: '2026-12-02T12:00:00Z', day: '2026-12-02', source: 'hae', payload: { miles: 3 } })
      await domain.observations.setSeries(run, Uint8Array.from({ length: 5000 }, (_, i) => i % 256))
      await domain.annotations.set(run, 'notes', 'ünïcode “quotes”')
      const gone = await domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'gone', occurredAt: '2026-12-03T12:00:00Z', day: '2026-12-03', source: 'hae', payload: {} })
      await domain.observations.remove(gone)
      const text = serializeSnapshot(await exportSnapshot(from))
      await importSnapshot(to, parseSnapshot(text))
      expect(await everything(to)).toBe(await everything(from))
      const restored = createDomain({ store: to, ids: createIdFactory(new Uint8Array(32).fill(3)) })
      expect(Array.from(await restored.observations.getSeries(run)).slice(0, 4)).toEqual([0, 1, 2, 3])
      expect(await restored.observations.status(gone)).toBe('removed')
      expect((await restored.goals.get(goal))?.title).toBe('Run')
    })
  })
}
