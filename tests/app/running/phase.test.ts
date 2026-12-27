import { describe, expect, it } from 'vitest'
import { createDomain } from '../../../src/domain.ts'
import { createIdFactory } from '../../../src/ids.ts'
import { createMemoryPair } from '../../../src/memory-store.ts'
import { loadPhase, startPlan } from '../../../src/app/running/model.ts'

const make = () => {
  let n = 0
  return createDomain({ store: createMemoryPair().a, ids: createIdFactory(new Uint8Array(32).fill(7)), newId: () => `n${++n}`.padEnd(21, '_') + 'A' })
}

describe('the training phase that tints the background', () => {
  it('is nothing until a plan is started', async () => {
    expect(await loadPhase(make(), '2026-12-27')).toBeUndefined()
  })
  it('follows the plan week: rebound, then build, then sharpen', async () => {
    const d = make()
    await startPlan(d, '2026-12-07')
    expect(await loadPhase(d, '2026-12-07')).toBe('rebound')
    expect(await loadPhase(d, '2026-12-14')).toBe('rebound')
    expect(await loadPhase(d, '2026-12-21')).toBe('build')
    expect(await loadPhase(d, '2027-01-11')).toBe('sharpen')
  })
  it('stays on the first phase before the start and the last after the end', async () => {
    const d = make()
    await startPlan(d, '2026-12-07')
    expect(await loadPhase(d, '2026-11-01')).toBe('rebound')
    expect(await loadPhase(d, '2027-06-01')).toBe('sharpen')
  })
})
