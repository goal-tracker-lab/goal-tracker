import { describe, expect, it } from 'vitest'
import { createIdFactory } from '../src/ids.ts'
import { createMemoryPair } from '../src/memory-store.ts'
import { migrateStore, StoreTooNewError, type Migration } from '../src/migrate.ts'

const ids = createIdFactory(new Uint8Array(32).fill(3))
const log: string[] = []
const m = (version: number, over: Partial<Migration> = {}): Migration => ({
  version, name: `m${version}`, up: async () => { log.push(`up${version}`) }, ...over,
})
const meta = async (store: ReturnType<typeof createMemoryPair>['a']) => {
  const largest = async (kind: string) => Math.max(0, ...(await store.list('meta')).flatMap(r => {
    const m = new RegExp(`^${kind}:(\\d+)$`).exec(String(r.value)); return m ? [Number(m[1])] : []
  }))
  return { version: await largest('schemaVersion'), minReader: await largest('minReader') }
}

describe('migrations', () => {
  it('runs every migration on a fresh store, in order, and records the version', async () => {
    log.length = 0
    const { a } = createMemoryPair()
    const result = await migrateStore(a, ids, [m(1), m(2), m(3)])
    expect(log).toEqual(['up1', 'up2', 'up3'])
    expect(result).toEqual({ version: 3, applied: [1, 2, 3] })
    expect(await meta(a)).toMatchObject({ version: 3 })
  })

  it('does nothing when the store is already current', async () => {
    log.length = 0
    const { a } = createMemoryPair()
    await migrateStore(a, ids, [m(1), m(2)])
    log.length = 0
    expect(await migrateStore(a, ids, [m(1), m(2)])).toEqual({ version: 2, applied: [] })
    expect(log).toEqual([])
  })

  it('runs only the migrations that are pending', async () => {
    log.length = 0
    const { a } = createMemoryPair()
    await migrateStore(a, ids, [m(1)])
    log.length = 0
    expect(await migrateStore(a, ids, [m(1), m(2), m(3)])).toEqual({ version: 3, applied: [2, 3] })
    expect(log).toEqual(['up2', 'up3'])
  })

  it('refuses data that an older app cannot read and writes nothing', async () => {
    const { a } = createMemoryPair()
    await migrateStore(a, ids, [m(1), m(2, { breaking: true })])
    const before = JSON.stringify(await a.list('meta', { includeDeleted: true }))
    await expect(migrateStore(a, ids, [m(1)])).rejects.toBeInstanceOf(StoreTooNewError)
    await expect(migrateStore(a, ids, [m(1)])).rejects.toThrow(/version 2/)
    expect(JSON.stringify(await a.list('meta', { includeDeleted: true }))).toBe(before)
  })

  it('lets an older app keep working when the newer migration was additive', async () => {
    log.length = 0
    const { a } = createMemoryPair()
    await migrateStore(a, ids, [m(1), m(2)])
    log.length = 0
    expect(await migrateStore(a, ids, [m(1)])).toEqual({ version: 2, applied: [] })
    expect(await meta(a)).toMatchObject({ version: 2 })
  })

  it('keeps the last good version when a migration fails, and retries it next time', async () => {
    log.length = 0
    const { a } = createMemoryPair()
    const boom = m(2, { up: async () => { throw new Error('boom') } })
    await expect(migrateStore(a, ids, [m(1), boom, m(3)])).rejects.toThrow('boom')
    expect(await meta(a)).toMatchObject({ version: 1 })
    expect(await migrateStore(a, ids, [m(1), m(2), m(3)])).toEqual({ version: 3, applied: [2, 3] })
  })

  it('rejects a migration list that is out of order or repeats a version', async () => {
    const { a } = createMemoryPair()
    await expect(migrateStore(a, ids, [m(2), m(1)])).rejects.toThrow(/ascending/)
    await expect(migrateStore(a, ids, [m(1), m(1)])).rejects.toThrow(/ascending/)
  })

  it('converges when two devices run the same migration before syncing', async () => {
    const { a, b, sync } = createMemoryPair()
    const seed = m(1, { up: async ({ store }) => { await store.upsert('goal', { id: 'seeded-goal'.padEnd(22, '_'), title: 'Default', domain: 'x' }) } })
    await migrateStore(a, ids, [seed])
    await migrateStore(b, ids, [seed])
    await sync()
    expect((await a.list('goal')).length).toBe(1)
    expect((await b.list('goal')).length).toBe(1)
    expect(await meta(a)).toEqual(await meta(b))
  })
})
