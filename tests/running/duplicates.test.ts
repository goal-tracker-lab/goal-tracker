import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import type { RunRecord } from '../../src/running/batch.ts'
import { findDuplicateRuns } from '../../src/running/duplicates.ts'
import { importBatch } from '../../src/running/import.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const t0 = Date.parse('2026-12-01T12:00:00Z')
const run = (key: string, origin: 'apple' | 'hae', startOffset: number, minutes: number): RunRecord => ({
  sourceKey: key, origin, start: t0 + startOffset * 1000, end: t0 + (startOffset + minutes * 60) * 1000, day: '2026-12-01',
  seconds: minutes * 60, traces: { hr: [], recovery: [] },
})
async function setup(runs: RunRecord[]) {
  const domain = createDomain({ store: createMemoryPair().a, ids: createIdFactory(new Uint8Array(32).fill(1)) })
  await importBatch(domain, { ignored: 0, restingDays: [], runs }, settings)
  return domain
}
const ids = async (domain: Awaited<ReturnType<typeof setup>>, key: string) => domain.observations.idFor('running', key)

describe('findDuplicateRuns', () => {
  it('groups the same run imported from Apple and from Health Auto Export', async () => {
    const d = await setup([run('apple:1', 'apple', 0, 30), run('hae:1', 'hae', 20, 30)])
    const groups = await findDuplicateRuns(d)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.sort()).toEqual([await ids(d, 'apple:1'), await ids(d, 'hae:1')].sort())
  })
  it('does not group runs that merely touch or barely overlap', async () => {
    const d = await setup([run('a', 'apple', 0, 30), run('b', 'hae', 30 * 60, 30), run('c', 'hae', 25 * 60, 10)])
    expect(await findDuplicateRuns(d)).toEqual([])
  })
  it('groups a short run inside a longer one when it is mostly covered', async () => {
    const d = await setup([run('a', 'apple', 0, 40), run('b', 'hae', 5 * 60, 30)])
    expect(await findDuplicateRuns(d)).toHaveLength(1)
  })
  it('ignores removed runs and manual logs', async () => {
    const d = await setup([run('a', 'apple', 0, 30), run('b', 'hae', 0, 30)])
    await d.observations.remove(await ids(d, 'b'))
    expect(await findDuplicateRuns(d)).toEqual([])
  })
  it('chains three overlapping copies into one group', async () => {
    const d = await setup([run('a', 'apple', 0, 30), run('b', 'hae', 10, 30), run('c', 'hae', 20, 30)])
    const groups = await findDuplicateRuns(d)
    expect(groups).toHaveLength(1)
    expect(groups[0]).toHaveLength(3)
  })
})
