import { describe, expect, it } from 'vitest'
import { SeriesIncompleteError } from '../src/domain.ts'
import { createIdFactory } from '../src/ids.ts'
import { createMemoryPair } from '../src/memory-store.ts'
import { assertReadable, migrateStore, StoreTooNewError, type Migration } from '../src/migrate.ts'
import { twoDevices } from './helpers.ts'

const obs = (sourceKey: string, occurredAt: string) => ({
  domain: 'running', kind: 'run', sourceKey, occurredAt, day: '2026-12-01', source: 'test', payload: {},
})

describe('time ordering', () => {
  it('orders observations by the moment they happened, not by the text of the timestamp', async () => {
    const { A } = twoDevices()
    // 19:42 at -05:00 is 00:42Z on the 24th: later than 00:30Z on the 24th, though it sorts earlier as text.
    const later = await A.observations.import(obs('late', '2026-12-23T19:42:00-05:00'))
    const earlier = await A.observations.import(obs('early', '2026-12-24T00:30:00Z'))
    expect((await A.observations.list()).map(o => o.id)).toEqual([earlier, later])
  })
})

describe('writes to things that do not exist', () => {
  it('refuses to attach a series to an unknown observation', async () => {
    const { A } = twoDevices()
    await expect(A.observations.setSeries('nope'.padEnd(22, '_'), new Uint8Array([1]))).rejects.toThrow(/does not exist/)
    expect(await A.observations.list()).toEqual([])
  })

  it('refuses to update an unknown goal', async () => {
    const { A } = twoDevices()
    await expect(A.goals.update('nope'.padEnd(22, '_'), { title: 'x' })).rejects.toThrow(/does not exist/)
    expect(await A.goals.list()).toEqual([])
  })
})

describe('series integrity', () => {
  it('refuses to read chunks that mix two versions of a series', async () => {
    const { A, a } = twoDevices({ chunkSize: 4 })
    const run = await A.observations.import(obs('k1', '2026-12-01T07:00:00Z'))
    await A.observations.setSeries(run, Uint8Array.from({ length: 8 }, (_, i) => i))
    const ids = createIdFactory(new Uint8Array(32).fill(7))
    // As if only part of a newer rewrite with the same chunk count had arrived.
    await a.upsert('seriesChunk', { id: ids.chunk(run, 1), bytes: new Uint8Array([9, 9, 9, 9]) })
    await expect(A.observations.getSeries(run)).rejects.toThrow(SeriesIncompleteError)
  })
})

describe('series chunks beyond the current count', () => {
  it('ignores a leftover chunk that is live again after the series was shortened', async () => {
    const { A, a } = twoDevices({ chunkSize: 4 })
    const run = await A.observations.import(obs('k1', '2026-12-01T07:00:00Z'))
    await A.observations.setSeries(run, Uint8Array.from({ length: 8 }, (_, i) => i))
    await A.observations.setSeries(run, new Uint8Array([7, 7, 7, 7]))
    const ids = createIdFactory(new Uint8Array(32).fill(7))
    await a.restore('seriesChunk', ids.chunk(run, 1))
    expect(await A.observations.getSeries(run)).toEqual(new Uint8Array([7, 7, 7, 7]))
  })
})

describe('schema version gate', () => {
  const ids = createIdFactory(new Uint8Array(32).fill(3))
  const m = (version: number, over: Partial<Migration> = {}): Migration => ({ version, name: `m${version}`, up: async () => {}, ...over })

  it('never lets the minimum reader version go backwards when an older app syncs later', async () => {
    const { a, b, sync, pause } = createMemoryPair()
    await migrateStore(a, ids, [m(1), m(2, { breaking: true }), m(3, { breaking: true })])
    await pause(10)
    await migrateStore(b, ids, [m(1), m(2, { breaking: true })])
    await sync()
    await expect(migrateStore(b, ids, [m(1), m(2, { breaking: true })])).rejects.toThrow(StoreTooNewError)
  })

  it('lets an app that is already running notice data it can no longer read', async () => {
    const { a, b, sync } = createMemoryPair()
    const old = [m(1), m(2, { breaking: true })]
    await migrateStore(a, ids, old)
    await migrateStore(b, ids, [...old, m(3, { breaking: true })])
    await sync()
    await expect(assertReadable(a, ids, 2)).rejects.toThrow(StoreTooNewError)
  })

  it('stops instead of guessing when a version record is not a number', async () => {
    const { a } = createMemoryPair()
    await a.upsert('meta', { id: ids.meta('minReader:x'), value: 'minReader:banana' })
    await expect(migrateStore(a, ids, [m(1)])).rejects.toThrow(/not a version number/)
  })
})

describe('observation status', () => {
  it('tells a new observation from a live one and from one the user removed', async () => {
    const { A } = twoDevices()
    const id = (await A.observations.import(obs('k1', '2026-12-01T07:00:00Z')))
    expect(await A.observations.status('never'.padEnd(22, '_'))).toBe('new')
    expect(await A.observations.status(id)).toBe('live')
    await A.observations.remove(id)
    expect(await A.observations.status(id)).toBe('removed')
  })
})

describe('settings', () => {
  it('stores a value per key and reads it back, with undefined for an unset key', async () => {
    const { A } = twoDevices()
    expect(await A.settings.get('maxHr')).toBeUndefined()
    await A.settings.set('maxHr', 189)
    await A.settings.set('manual', [1, 2, 3, 4])
    expect(await A.settings.get('maxHr')).toBe(189)
    expect(await A.settings.get('manual')).toEqual([1, 2, 3, 4])
  })
  it('merges settings edited on two devices, and a later edit of one key wins', async () => {
    const { A, B, sync, pause } = twoDevices()
    await A.settings.set('maxHr', 189)
    await sync()
    await A.settings.set('restingHr', 55)
    await B.settings.set('planStart', '2026-12-01')
    await pause(5)
    await B.settings.set('maxHr', 190)
    await sync()
    for (const D of [A, B]) {
      expect(await D.settings.get('maxHr')).toBe(190)
      expect(await D.settings.get('restingHr')).toBe(55)
      expect(await D.settings.get('planStart')).toBe('2026-12-01')
    }
  })
  it('lets a later set beat an earlier removal of the same setting on another device', async () => {
    const { a, A, B, sync, pause } = twoDevices()
    await A.settings.set('maxHr', 189)
    await sync()
    const ids = createIdFactory(new Uint8Array(32).fill(7))
    await a.softDelete('meta', ids.meta('setting:maxHr')) // as if another device had cleared it
    await pause(10)
    await B.settings.set('maxHr', 190)
    await sync()
    expect(await A.settings.get('maxHr')).toBe(190)
  })
  it('does not disturb the schema version gate', async () => {
    const { a, A } = twoDevices()
    await A.settings.set('minReader', 'minReader:99')
    await expect(assertReadable(a, createIdFactory(new Uint8Array(32).fill(7)), 1)).resolves.toBeUndefined()
  })
})

describe('finding the slot a run is linked to', () => {
  it('returns the slot of the newest live link, and nothing after an unlink or a removal', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const s1 = await A.slots.add(plan, { title: 's1' })
    const s2 = await A.slots.add(plan, { title: 's2' })
    const run = await A.observations.import(obs('k1', '2026-12-01T07:00:00Z'))
    expect(await A.links.slotFor(run)).toBeUndefined()
    await A.links.link(s1, run)
    expect(await A.links.slotFor(run)).toBe(s1)
    await A.links.link(s2, run)
    expect(await A.links.slotFor(run)).toBe(s2)
    await A.links.unlink(s2, run)
    expect(await A.links.slotFor(run)).toBeUndefined()
  })
})
