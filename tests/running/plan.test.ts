import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import { applyTemplate, eightWeekRebuild, slotDetails, weekFor } from '../../src/running/plan.ts'

const sessions = eightWeekRebuild.sessions
const find = (id: string) => sessions.find(s => s.key === id)!

describe('the eight-week rebuild template', () => {
  it('has four sessions in each of eight weeks, with ids week-then-row', () => {
    expect(sessions).toHaveLength(32)
    expect(sessions.map(s => s.key).slice(0, 5)).toEqual(['w1_r1', 'w1_r2', 'w1_r3', 'w1_r4', 'w2_r1'])
    expect(new Set(sessions.map(s => s.key)).size).toBe(32)
  })
  it('starts easy, adds intervals and strides from week 3, and only extends the intervals from week 6', () => {
    expect(find('w1_r2').title).toBe('Zone 2 Rebuild')
    expect(find('w3_r2').title).toBe('Cruise Threshold Intervals')
    expect(find('w3_r4')).toMatchObject({ title: 'Base + Strides', optional: true })
    expect(find('w5_r2').details).not.toMatch(/add one rep/)
    expect(find('w6_r2').details).toMatch(/add one rep/)
  })
  it('makes the third session of weeks one and eight a repeatable benchmark', () => {
    expect(find('w1_r3')).toMatchObject({ title: 'Treadmill Benchmark', benchmark: true })
    expect(find('w8_r3')).toMatchObject({ title: 'Treadmill Benchmark', benchmark: true })
    expect(find('w8_r3').details).toMatch(/Repeat Week 1/)
    expect(find('w4_r3').benchmark).toBeUndefined()
  })
  it('keeps exactly one optional session in the early weeks and two from week three', () => {
    expect(sessions.filter(s => s.week === 2 && s.optional)).toHaveLength(1)
    expect(sessions.filter(s => s.week === 3 && s.optional)).toHaveLength(1)
  })
})

describe('weekFor', () => {
  it('counts weeks from the plan start and stays within one to eight', () => {
    expect(weekFor('2026-12-01', '2026-11-20')).toBe(1)
    expect(weekFor('2026-12-01', '2026-12-07')).toBe(1)
    expect(weekFor('2026-12-01', '2026-12-08')).toBe(2)
    expect(weekFor('2026-12-01', '2027-03-01')).toBe(8)
  })
})

describe('applying a template', () => {
  const setup = () => {
    const pair = createMemoryPair()
    const ids = createIdFactory(new Uint8Array(32).fill(5))
    const domain = createDomain({ store: pair.a, ids })
    return { ...pair, domain }
  }
  it('creates one slot per session in week order, dated to the start of its week', async () => {
    const { domain } = setup()
    const plan = await applyTemplate(domain, { goalId: 'g', template: eightWeekRebuild, startDay: '2026-12-01' })
    const slots = await domain.slots.list(plan)
    expect(slots).toHaveLength(32)
    expect(slots[0]).toMatchObject({ title: 'Zone 2 Rebuild', scheduledDay: '2026-12-01', optional: false })
    expect(slots[4]!.scheduledDay).toBe('2026-12-08')
    expect(slots[31]!.scheduledDay).toBe('2027-01-19')
    expect(slotDetails(slots[2]!)).toMatchObject({ key: 'w1_r3', benchmark: true, week: 1 })
  })
  it('is safe to apply twice and keeps the user’s reordering', async () => {
    const { domain } = setup()
    const input = { goalId: 'g', template: eightWeekRebuild, startDay: '2026-12-01' }
    const plan = await applyTemplate(domain, input)
    const before = await domain.slots.list(plan)
    await domain.slots.move(before[3]!.id, { after: null })
    expect(await applyTemplate(domain, input)).toBe(plan)
    const after = await domain.slots.list(plan)
    expect(after).toHaveLength(32)
    expect(after[0]!.id).toBe(before[3]!.id)
  })
  it('gives two devices the same plan with no duplicate slots', async () => {
    const { a, b, sync } = createMemoryPair()
    const ids = createIdFactory(new Uint8Array(32).fill(5))
    const A = createDomain({ store: a, ids })
    const B = createDomain({ store: b, ids })
    const input = { goalId: 'g', template: eightWeekRebuild, startDay: '2026-12-01' }
    const planA = await applyTemplate(A, input)
    const planB = await applyTemplate(B, input)
    await sync()
    expect(planB).toBe(planA)
    expect(await A.slots.list(planA)).toHaveLength(32)
    expect(await B.slots.list(planA)).toHaveLength(32)
  })
})
