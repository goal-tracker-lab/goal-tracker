import { describe, expect, it } from 'vitest'
import { twoDevices } from './helpers.ts'

const run = (over: object = {}) => ({
  domain: 'running', kind: 'run', sourceKey: 'apple:1:2:Watch', occurredAt: '2026-12-23T19:42:00-05:00',
  day: '2026-12-23', source: 'apple', payload: { seconds: 1648, avg: 148 }, ...over,
})

describe('observations', () => {
  it('imports a source record once, returning the same id every time', async () => {
    const { A } = twoDevices()
    const first = await A.observations.import(run())
    const again = await A.observations.import(run())
    expect(again).toBe(first)
    expect(await A.observations.list('running')).toHaveLength(1)
    expect(await A.observations.get(first)).toMatchObject({ day: '2026-12-23', payload: { seconds: 1648, avg: 148 } })
  })

  it('refreshes the payload on re-import without touching annotations or links', async () => {
    const { A } = twoDevices()
    const id = await A.observations.import(run())
    await A.annotations.set(id, 'mph', 5.2)
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 'Run 1' })
    await A.links.link(slot, id)
    await A.observations.import(run({ payload: { seconds: 1700, avg: 150 } }))
    expect((await A.observations.get(id))?.payload).toEqual({ seconds: 1700, avg: 150 })
    expect(await A.annotations.list(id)).toEqual({ mph: 5.2 })
    expect(await A.links.effectiveRun(slot)).toBe(id)
  })

  it('collapses the same source record imported on two devices into one observation', async () => {
    const { A, B, sync } = twoDevices()
    await A.observations.import(run())
    await B.observations.import(run())
    await sync()
    expect(await A.observations.list('running')).toHaveLength(1)
    expect(await B.observations.list('running')).toHaveLength(1)
  })

  it('keeps ids free of the source key', async () => {
    const { A } = twoDevices()
    const id = await A.observations.import(run())
    expect(id).not.toContain('apple')
  })
})

describe('series chunks', () => {
  it('splits bytes across chunks and reassembles them exactly', async () => {
    const { A } = twoDevices({ chunkSize: 4 })
    const id = await A.observations.import(run())
    const bytes = Uint8Array.from({ length: 11 }, (_, i) => i * 3)
    await A.observations.setSeries(id, bytes)
    expect(await A.observations.getSeries(id)).toEqual(bytes)
  })

  it('drops surplus chunks when a shorter series replaces a longer one', async () => {
    const { A } = twoDevices({ chunkSize: 4 })
    const id = await A.observations.import(run())
    await A.observations.setSeries(id, new Uint8Array(12).fill(9))
    await A.observations.setSeries(id, new Uint8Array([1, 2, 3]))
    expect(await A.observations.getSeries(id)).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('returns an empty series when none was stored', async () => {
    const { A } = twoDevices()
    const id = await A.observations.import(run())
    expect(await A.observations.getSeries(id)).toEqual(new Uint8Array(0))
  })

  it('never writes a chunk over the default limit', async () => {
    const { A, a } = twoDevices()
    const id = await A.observations.import(run())
    await A.observations.setSeries(id, new Uint8Array(600_000))
    const chunks = await a.list('seriesChunk')
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) expect((c.bytes as Uint8Array).length).toBeLessThanOrEqual(256 * 1024)
  })
})

describe('annotations', () => {
  it('stores one value per key and lists them', async () => {
    const { A } = twoDevices()
    const id = await A.observations.import(run())
    await A.annotations.set(id, 'mph', 5.2)
    await A.annotations.set(id, 'lift', 'upper')
    expect(await A.annotations.list(id)).toEqual({ mph: 5.2, lift: 'upper' })
  })

  it('removes a key on clear and brings it back when set again', async () => {
    const { A } = twoDevices()
    const id = await A.observations.import(run())
    await A.annotations.set(id, 'note', 'first')
    await A.annotations.clear(id, 'note')
    expect(await A.annotations.list(id)).toEqual({})
    await A.annotations.set(id, 'note', 'second')
    expect(await A.annotations.list(id)).toEqual({ note: 'second' })
  })

  it('keeps readings entered for different keys on two devices', async () => {
    const { A, B, sync } = twoDevices()
    const id = await A.observations.import(run())
    await sync()
    await A.annotations.set(id, 'mph', 5.2)
    await B.annotations.set(id, 'incline', 0.5)
    await sync()
    expect(await A.annotations.list(id)).toEqual({ mph: 5.2, incline: 0.5 })
    expect(await B.annotations.list(id)).toEqual({ mph: 5.2, incline: 0.5 })
  })

  it('lets the later value win when both devices set the same key', async () => {
    const { A, B, sync, pause } = twoDevices()
    const id = await A.observations.import(run())
    await sync()
    await A.annotations.set(id, 'mph', 5.2)
    await pause(5)
    await B.annotations.set(id, 'mph', 5.4)
    await sync()
    expect((await A.annotations.list(id)).mph).toBe(5.4)
    expect((await B.annotations.list(id)).mph).toBe(5.4)
  })
})

describe('goals', () => {
  const goal = { domain: 'running', title: 'Run 5k under 25:00', metricKey: 'pace', direction: 'decrease' as const, target: 25, unit: 'min', startDay: '2026-12-01' }

  it('creates, lists and updates a goal', async () => {
    const { A } = twoDevices()
    const id = await A.goals.create(goal)
    expect(await A.goals.get(id)).toMatchObject({ title: 'Run 5k under 25:00', status: 'active', endDay: null })
    await A.goals.update(id, { target: 24 })
    expect(await A.goals.get(id)).toMatchObject({ target: 24, title: 'Run 5k under 25:00' })
    expect((await A.goals.list()).map(g => g.id)).toEqual([id])
  })

  it('changes status without touching other fields', async () => {
    const { A } = twoDevices()
    const id = await A.goals.create(goal)
    await A.goals.update(id, { status: 'done' })
    expect(await A.goals.get(id)).toMatchObject({ status: 'done', target: 25 })
  })

  it('rejects an unknown direction', async () => {
    const { A } = twoDevices()
    await expect(A.goals.create({ ...goal, direction: 'sideways' as never })).rejects.toThrow(/direction/)
  })
})

describe('goals', () => {
  const input = { domain: 'running', title: 'Run 5', metricKey: 'run.miles', direction: 'increase' as const, target: 5, unit: 'mi', startDay: '2026-12-01' }

  it('can be removed, and then neither list nor get returns them', async () => {
    const { A } = twoDevices()
    const keep = await A.goals.create({ ...input, title: 'Keep' })
    const gone = await A.goals.create({ ...input, title: 'Gone' })
    await A.goals.remove(gone)
    expect((await A.goals.list()).map(g => g.title)).toEqual(['Keep'])
    expect(await A.goals.get(gone)).toBeUndefined()
    expect(await A.goals.get(keep)).toBeDefined()
  })

  it('stay removed on the other device after sync, even if it edited the goal meanwhile', async () => {
    const { A, B, sync, pause } = twoDevices()
    const id = await A.goals.create(input)
    await sync()
    await A.goals.remove(id)
    await pause(10)
    await B.goals.update(id, { title: 'Edited elsewhere' })
    await sync()
    expect(await A.goals.get(id)).toBeUndefined()
    expect(await B.goals.get(id)).toBeUndefined()
  })

  it('refuse to remove one that does not exist', async () => {
    const { A } = twoDevices()
    await expect(A.goals.remove('nope'.padEnd(21, '_') + 'A')).rejects.toThrow(/does not exist/)
  })
})
