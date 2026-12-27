import { describe, expect, it } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { MemoryStore } from '../../src/memory-store.ts'
import { exportSnapshot, importSnapshot, parseSnapshot, serializeSnapshot, type Snapshot } from '../../src/backup/snapshot.ts'
import { domainView, dumpRows, forSeeds, fullSync, makeDevices, rng, secret, type Rng } from './kit.ts'
import { randomStep, seedState, settingKeys } from './ops.ts'

const timeout = 600_000
const now = () => new Date('2026-12-26T10:00:00Z')
const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
const rechecksum = (s: Snapshot) => ({ ...s, checksum: hex(sha256(new TextEncoder().encode(JSON.stringify(s.tables)))) })
const content = (store: MemoryStore) => dumpRows(store, { withUpdatedAt: false, dropNulls: true })
const byId = (rows: Record<string, unknown>[]) => new Map(rows.map(r => [r.id as string, r]))

/** A random store state made by random user actions on 1-3 devices; returns one device's store (synced or not). */
async function randomState(r: Rng) {
  const { devices, advance } = makeDevices(r, r.int(2, 3))
  await seedState(r, devices)
  const history = { removed: new Set<string>(), restored: new Set<string>(), counts: {} }
  for (let i = 0, n = r.int(30, 60); i < n; i++) await randomStep(r, devices, advance, history, [])
  if (r.chance(0.5)) fullSync(devices.map(d => d.store))
  return r.pick(devices).store
}
const freshStore = (name: string) => new MemoryStore(name, () => 5_000_000)
const domainOf = (store: MemoryStore) => createDomain({ store, ids: createIdFactory(secret) }, { chunkSize: 16 })

describe('fuzz: snapshot export / import', () => {
  it('ExportImport_RandomState_EmptyTargetEqualsSourceAndRoundTrips', async () => {
    await forSeeds('snapshot round trip', async seed => {
      const r = rng(seed)
      const source = await randomState(r)
      const text = serializeSnapshot(await exportSnapshot(source, { now }))
      const target = freshStore('z')
      const result = await importSnapshot(target, parseSnapshot(text), { mode: r.pick(['missing', 'overwrite'] as const) })
      expect(result.skipped).toBe(0)
      expect(await content(target)).toEqual(await content(source))
      expect(await domainView(domainOf(target), target, settingKeys)).toEqual(await domainView(domainOf(source), source, settingKeys))
      // Export of the restored store is the same text (apart from nothing: same clock-free content).
      expect(serializeSnapshot(await exportSnapshot(target, { now }))).toBe(text)
      // Importing again writes nothing, in either mode.
      expect((await importSnapshot(target, parseSnapshot(text), { mode: 'overwrite' })).written).toBe(0)
      expect((await importSnapshot(target, parseSnapshot(text))).written).toBe(0)
    })
  }, timeout)

  it('Import_IntoDeviceWithOtherData_MissingKeepsExistingAndOverwriteMatchesSource', async () => {
    await forSeeds('snapshot into populated store', async seed => {
      const r = rng(seed)
      const source = await randomState(r)
      const snapshot = parseSnapshot(serializeSnapshot(await exportSnapshot(source, { now })))
      const mode = r.pick(['missing', 'overwrite'] as const)
      const target = await randomState(r)
      const beforeTables = await content(target)
      const sourceRows = await content(source)
      await importSnapshot(target, snapshot, { mode })
      const after = await content(target)
      for (const [table, rows] of Object.entries(sourceRows)) {
        const got = byId(after[table]!)
        for (const row of rows) {
          const had = byId(beforeTables[table]!).get(row.id as string)
          const want = mode === 'missing' && had ? had : row
          expect(got.get(row.id as string), `${mode} ${table} ${String(row.id)}`).toEqual(want)
        }
      }
      // Rows the snapshot does not mention are untouched.
      for (const [table, rows] of Object.entries(after)) {
        const mentioned = new Set(sourceRows[table]!.map(row => row.id))
        for (const row of rows) if (!mentioned.has(row.id)) expect(row).toEqual(byId(beforeTables[table]!).get(row.id as string))
      }
    })
  }, timeout)

  it('Parse_RandomlyDamagedText_RejectsWithErrorOrImportsCleanly', async () => {
    await forSeeds('damaged text', async seed => {
      const r = rng(seed)
      const source = await randomState(r)
      let text = serializeSnapshot(await exportSnapshot(source, { now }))
      const damage = r.int(0, 3)
      if (damage === 0) text = text.slice(0, r.int(0, text.length - 1))
      else if (damage === 1) for (let i = 0, n = r.int(1, 4); i < n; i++) { const at = r.int(0, text.length - 1); text = text.slice(0, at) + String.fromCharCode(r.int(32, 126)) + text.slice(at + 1) }
      else if (damage === 2) { const at = r.int(0, text.length); text = text.slice(0, at) + r.pick(['{', '"', ',', 'null', '"__proto__":{}', '\u0000']) + text.slice(at) }
      else { const at = r.int(0, text.length - 1); text = text.slice(0, at) + text.slice(at + r.int(1, 30)) }
      const target = await randomState(rng(seed + 100_000))
      const before = await dumpRows(target)
      let parsed: Snapshot | undefined
      try { parsed = parseSnapshot(text) } catch (error) { expect(error).toBeInstanceOf(Error); return }
      try { await importSnapshot(target, parsed) } catch (error) {
        expect(error).toBeInstanceOf(Error)
        expect(await dumpRows(target)).toEqual(before)
      }
    })
  }, timeout)

  it('Import_HandEditedSnapshotWithValidChecksum_RejectsBeforeWritingAnything', async () => {
    const mutations: ((s: Snapshot, r: Rng) => void)[] = [
      (s, r) => { const rows = s.tables[r.pick(Object.keys(s.tables))]!; if (rows.length) (r.pick(rows) as unknown as Record<string, unknown>).isDeleted = r.pick(['true', 1, null]) },
      (s, r) => { const rows = s.tables[r.pick(Object.keys(s.tables))]!; if (rows.length) r.pick(rows).id = r.pick(['', 'short', 'x'.repeat(22), '__proto__', 'constructor', 'a'.repeat(21) + 'B']) },
      (s, r) => { const rows = s.tables.goal!; if (rows.length) (r.pick(rows).columns as Record<string, unknown>).target = r.pick(['5', null, [], { $bytes: 'AA==' }, true]) },
      (s, r) => { const rows = s.tables.seriesChunk!; if (rows.length) (r.pick(rows).columns as Record<string, unknown>).bytes = r.pick([{ $bytes: '!!' }, { $bytes: 'AAA' }, 'AAAA', { $bytes: 5 }, {}]) },
      (s, r) => { const rows = s.tables[r.pick(Object.keys(s.tables))]!; if (rows.length) (r.pick(rows).columns as Record<string, unknown>)[r.pick(['bogus', 'isDeleted', 'id', 'updatedAt', 'toString', 'hasOwnProperty'])] = 'x' },
      s => { (s.tables as Record<string, unknown>).bogus = [] },
      s => { Object.defineProperty(s.tables, 'constructor', { value: [], enumerable: true, writable: true, configurable: true }) },
      (s, r) => { (s.tables as Record<string, unknown>)[r.pick(Object.keys(s.tables))] = r.pick([{}, 'rows', null, 5]) },
      (s, r) => { const rows = s.tables[r.pick(Object.keys(s.tables))]!; if (rows.length) rows[r.int(0, rows.length - 1)] = r.pick([null, 5, 'row', []]) as never },
      (s, r) => { const rows = s.tables[r.pick(Object.keys(s.tables))]!; if (rows.length) (r.pick(rows) as unknown as Record<string, unknown>).columns = r.pick([null, [], 'x']) },
    ]
    await forSeeds('hand-edited snapshot', async seed => {
      const r = rng(seed)
      const source = await randomState(r)
      const snapshot = structuredClone(await exportSnapshot(source, { now }))
      const valid = serializeSnapshot(rechecksum(snapshot))
      for (let i = 0, n = r.int(1, 3); i < n; i++) { try { r.pick(mutations)(snapshot, r) } catch { /* an earlier mutation made this one inapplicable */ } }
      let text = serializeSnapshot(rechecksum(snapshot))
      if (text === valid) return
      // Also inject an own "__proto__" key the way JSON.parse would see it, sometimes.
      if (r.chance(0.2)) text = text.replace('"columns":{', '"columns":{"__proto__":{"polluted":1},')
      const target = await randomState(rng(seed + 200_000))
      const before = await dumpRows(target)
      let error: unknown
      try { await importSnapshot(target, parseSnapshot(text)) } catch (e) { error = e }
      expect(error, 'a malformed snapshot was accepted').toBeInstanceOf(Error)
      expect(await dumpRows(target)).toEqual(before)
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    })
  }, timeout)
})
