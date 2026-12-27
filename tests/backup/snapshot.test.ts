import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import { tableNames } from '../../src/schema.ts'
import { exportSnapshot, importSnapshot, parseSnapshot, serializeSnapshot } from '../../src/backup/snapshot.ts'
import type { Store } from '../../src/store.ts'

const ids = createIdFactory(new Uint8Array(32).fill(8))
const id = (n: string) => n.padEnd(21, '_') + 'A'
const now = () => new Date('2026-12-26T10:00:00Z')

async function fill(store: Store) {
  const domain = createDomain({ store, ids, newId: (() => { let n = 0; return () => id('n' + ++n) })() })
  const goal = await domain.goals.create({ domain: 'running', title: 'Run 10k', metricKey: 'run.miles', direction: 'increase', target: 6.2, unit: 'mi', startDay: '2026-12-01' })
  const run = await domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'k', occurredAt: '2026-12-02T12:00:00Z', day: '2026-12-02', source: 'hae', payload: { miles: 3 } })
  await domain.observations.setSeries(run, Uint8Array.from({ length: 3000 }, (_, i) => i % 251))
  await domain.annotations.set(run, 'notes', 'felt good — “quotes” & ünïcode')
  await domain.settings.set('maxHr', 189)
  const gone = await domain.observations.import({ domain: 'running', kind: 'run', sourceKey: 'gone', occurredAt: '2026-12-03T12:00:00Z', day: '2026-12-03', source: 'hae', payload: {} })
  await domain.observations.remove(gone)
  return { domain, goal, run, gone }
}
const everything = async (store: Store) => Object.fromEntries(await Promise.all(tableNames.map(async t =>
  [t, (await store.list(t, { includeDeleted: true })).map(({ updatedAt: _u, ...r }) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined))).sort((a, b) => String(a.id).localeCompare(String(b.id)))] as const)))

describe('snapshot', () => {
  it('copies every row, including deleted ones and binary data, into an empty store', async () => {
    const { a, b } = createMemoryPair()
    await fill(a)
    const snapshot = await exportSnapshot(a, { now })
    const result = await importSnapshot(b, snapshot)
    expect(await everything(b)).toEqual(await everything(a))
    expect(result.written).toBeGreaterThan(5)
    expect(result.skipped).toBe(0)
  })

  it('survives being written to text and read back', async () => {
    const { a, b } = createMemoryPair()
    await fill(a)
    const text = serializeSnapshot(await exportSnapshot(a, { now }))
    await importSnapshot(b, parseSnapshot(text))
    expect(await everything(b)).toEqual(await everything(a))
  })

  it('is stable: exporting twice gives identical text', async () => {
    const { a } = createMemoryPair()
    await fill(a)
    expect(serializeSnapshot(await exportSnapshot(a, { now }))).toBe(serializeSnapshot(await exportSnapshot(a, { now })))
  })

  it('does not overwrite rows the target already has unless asked', async () => {
    const { a, b } = createMemoryPair()
    const { goal } = await fill(a)
    await b.upsert('goal', { id: goal, title: 'Edited on the new device' })
    const snapshot = await exportSnapshot(a, { now })
    expect(await importSnapshot(b, snapshot)).toMatchObject({ skipped: 1 })
    expect((await b.get('goal', goal))!.title).toBe('Edited on the new device')
    await importSnapshot(b, snapshot, { mode: 'overwrite' })
    expect((await b.get('goal', goal))!.title).toBe('Run 10k')
  })

  it('is safe to import twice', async () => {
    const { a, b } = createMemoryPair()
    await fill(a)
    const snapshot = await exportSnapshot(a, { now })
    await importSnapshot(b, snapshot)
    const again = await importSnapshot(b, snapshot)
    expect(again.written).toBe(0)
    expect(await everything(b)).toEqual(await everything(a))
  })

  it('keeps a deleted row deleted when restoring over a store that has it live (overwrite mode)', async () => {
    const { a, b } = createMemoryPair()
    const { gone } = await fill(a)
    await b.upsert('observation', { id: gone, domain: 'running', kind: 'run' })
    await importSnapshot(b, await exportSnapshot(a, { now }), { mode: 'overwrite' })
    expect((await b.get('observation', gone, { includeDeleted: true }))!.isDeleted).toBe(true)
  })

  it('brings a row back to life when the snapshot has it live and the store has it deleted (overwrite mode)', async () => {
    const { a, b } = createMemoryPair()
    const { goal } = await fill(a)
    await b.upsert('goal', { id: goal, title: 'x' })
    await b.softDelete('goal', goal)
    await importSnapshot(b, await exportSnapshot(a, { now }), { mode: 'overwrite' })
    expect((await b.get('goal', goal))!.title).toBe('Run 10k')
  })

  it('writes nothing when an overwrite restore finds the store already identical', async () => {
    const { a, b } = createMemoryPair()
    await fill(a)
    const snapshot = await exportSnapshot(a, { now })
    await importSnapshot(b, snapshot, { mode: 'overwrite' })
    const total = Object.values(snapshot.tables).flat().length
    expect(await importSnapshot(b, snapshot, { mode: 'overwrite' })).toEqual({ written: 0, skipped: total })
  })

  it('rejects text that has been cut short or edited', async () => {
    const { a } = createMemoryPair()
    await fill(a)
    const text = serializeSnapshot(await exportSnapshot(a, { now }))
    expect(() => parseSnapshot(text.slice(0, text.length - 50))).toThrow(/not a valid|corrupt|JSON/i)
    expect(() => parseSnapshot(text.replace('Run 10k', 'Run 11k'))).toThrow(/checksum/i)
    expect(() => parseSnapshot('{}')).toThrow(/snapshot/i)
    expect(() => parseSnapshot('[]')).toThrow(/snapshot/i)
  })

  it('refuses a snapshot from a newer app that has a table or column this one does not know', async () => {
    const { a, b } = createMemoryPair()
    await fill(a)
    const snapshot = await exportSnapshot(a, { now })
    const withColumn = structuredClone(snapshot) as any
    withColumn.tables.goal[0].columns.futureField = 'x'
    await expect(importSnapshot(b, withColumn)).rejects.toThrow(/column/i)
    const withTable = structuredClone(snapshot) as any
    withTable.tables.recipes = []
    await expect(importSnapshot(b, withTable)).rejects.toThrow(/table/i)
    expect(await b.list('goal', { includeDeleted: true })).toEqual([])
  })

  it('records when and by which format it was made', async () => {
    const { a } = createMemoryPair()
    const s = await exportSnapshot(a, { now })
    expect(s).toMatchObject({ format: 'goal-tracker-snapshot', formatVersion: 1, exportedAt: '2026-12-26T10:00:00.000Z' })
  })

  describe('bad snapshots are refused before anything is written', () => {
    const base = (rows: unknown, table = 'goal') => ({
      format: 'goal-tracker-snapshot', formatVersion: 1, exportedAt: '2026-12-26T10:00:00.000Z', checksum: 'x',
      tables: { goal: [{ id: id('good'), isDeleted: false, columns: { title: 'ok' } }], ...{ [table]: rows } },
    }) as never
    const refused = async (snapshot: unknown, message: RegExp) => {
      const { a } = createMemoryPair()
      await expect(importSnapshot(a, snapshot as never)).rejects.toThrow(message)
      expect(await a.list('goal', { includeDeleted: true })).toHaveLength(0)
    }
    it('a column named like an inherited property', async () => {
      await refused(base([{ id: id('good'), isDeleted: false, columns: { title: 'ok' } }, { id: id('bad'), isDeleted: false, columns: { constructor: { $bytes: 'AAAA' } } }]), /unknown|constructor/i)
      await refused(base([{ id: id('bad'), isDeleted: false, columns: { toString: { $bytes: 'AAAA' } } }]), /unknown|toString/i)
    })
    it('binary data that is not base64', async () => {
      const { a } = createMemoryPair()
      const snap = { format: 'goal-tracker-snapshot', formatVersion: 1, exportedAt: 'x', checksum: 'x', tables: { seriesChunk: [{ id: id('c'), isDeleted: false, columns: { bytes: { $bytes: '!!!' } } }], goal: [{ id: id('good'), isDeleted: false, columns: { title: 'ok' } }] } }
      await expect(importSnapshot(a, snap as never)).rejects.toThrow(/base64.*seriesChunk\.bytes/)
      expect(await a.list('goal', { includeDeleted: true })).toHaveLength(0)
    })
    it('a row without a usable id', async () => {
      await refused(base([{ id: 42, isDeleted: false, columns: {} }]), /id/)
      await refused(base([{ isDeleted: false, columns: {} }]), /id/)
      await refused(base([{ id: '', isDeleted: false, columns: {} }]), /id/)
      await refused(base([{ id: 'short', isDeleted: false, columns: {} }]), /id/)
    })
    it('a deleted flag that is not true or false', async () => {
      await refused(base([{ id: id('bad'), isDeleted: 'no', columns: {} }]), /isDeleted|deleted/)
    })
    it('rows that are not objects or lack columns, and tables that are not lists', async () => {
      await refused(base([null]), /row/)
      await refused(base([{ id: id('bad'), isDeleted: false }]), /columns/)
      await refused(base({ a: 1 }), /list|rows/)
    })
    it('a number that is not finite', async () => {
      await refused(base([{ id: id('bad'), isDeleted: false, columns: { target: Infinity } }]), /target/)
    })
    it('text read from a file with an unknown format version', () => {
      expect(() => parseSnapshot(JSON.stringify({ format: 'goal-tracker-snapshot', formatVersion: 2, tables: {} }))).toThrow(/format 2/)
    })
  })

  it('overwrite mode clears columns the snapshot does not have', async () => {
    const { a } = createMemoryPair()
    await a.upsert('goal', { id: id('g'), title: 'backup', domain: 'running', metricKey: 'm', direction: 'increase', startDay: '2026-12-01', status: 'active' })
    const snapshot = await exportSnapshot(a, { now })
    await a.upsert('goal', { id: id('g'), target: 99, status: 'done' })
    await importSnapshot(a, snapshot, { mode: 'overwrite' })
    const row = await a.get('goal', id('g'))
    expect(row?.title).toBe('backup')
    expect(row?.status).toBe('active')
    expect(row?.target ?? null).toBeNull()
  })
  it('overwrite mode notices a column that differs only in a field the snapshot leaves empty', async () => {
    const { a } = createMemoryPair()
    await a.upsert('goal', { id: id('g'), title: 'same', domain: 'running', metricKey: 'm', direction: 'increase', startDay: '2026-12-01', status: 'active' })
    const snapshot = await exportSnapshot(a, { now })
    await a.upsert('goal', { id: id('g'), unit: 'km' })
    const result = await importSnapshot(a, snapshot, { mode: 'overwrite' })
    expect(result.written).toBe(1)
  })

  describe('owner id', () => {
    it('is recorded when given, survives text, and is left out otherwise', async () => {
      const { a } = createMemoryPair()
      await fill(a)
      const withOwner = parseSnapshot(serializeSnapshot(await exportSnapshot(a, { now, ownerId: 'someOwnerId' })))
      expect(withOwner.ownerId).toBe('someOwnerId')
      const without = parseSnapshot(serializeSnapshot(await exportSnapshot(a, { now })))
      expect('ownerId' in without).toBe(false)
    })
    it('does not change the checksum, so older files and newer files verify the same way', async () => {
      const { a } = createMemoryPair()
      await fill(a)
      const x = await exportSnapshot(a, { now, ownerId: 'one' })
      const y = await exportSnapshot(a, { now })
      expect(x.checksum).toBe(y.checksum)
    })
    it('refuses an owner id that is not text', () => {
      const text = JSON.stringify({ format: 'goal-tracker-snapshot', formatVersion: 1, exportedAt: 'x', checksum: 'x', ownerId: 5, tables: {} })
      expect(() => parseSnapshot(text)).toThrow(/owner/i)
    })
  })
})
