import { describe, expect, it } from 'vitest'
import { twoDevices } from './helpers.ts'

const obs = (key: string) => ({
  domain: 'running', kind: 'run', sourceKey: key, occurredAt: '2026-12-23T19:42:00-05:00',
  day: '2026-12-23', source: 'apple', payload: {},
})
const titles = async (d: ReturnType<typeof twoDevices>['A'], plan: string) => (await d.slots.list(plan)).map(s => s.title)

describe('slot order', () => {
  it('appends new slots at the end', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    await A.slots.add(plan, { title: 'one' })
    await A.slots.add(plan, { title: 'two' })
    await A.slots.add(plan, { title: 'three' })
    expect(await titles(A, plan)).toEqual(['one', 'two', 'three'])
  })

  it('inserts after a given slot, or first when after is null', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const one = await A.slots.add(plan, { title: 'one' })
    await A.slots.add(plan, { title: 'three' })
    await A.slots.add(plan, { title: 'two' }, { after: one })
    await A.slots.add(plan, { title: 'zero' }, { after: null })
    expect(await titles(A, plan)).toEqual(['zero', 'one', 'two', 'three'])
  })

  it('moves a slot with one write and keeps the others in place', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const one = await A.slots.add(plan, { title: 'one' })
    const two = await A.slots.add(plan, { title: 'two' })
    const three = await A.slots.add(plan, { title: 'three' })
    await A.slots.move(three, { after: one })
    expect(await titles(A, plan)).toEqual(['one', 'three', 'two'])
    await A.slots.move(two, { after: null })
    expect(await titles(A, plan)).toEqual(['two', 'one', 'three'])
  })

  it('shows both slots in the same order on both devices after concurrent inserts at one spot', async () => {
    const { A, B, sync } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const first = await A.slots.add(plan, { title: 'first' })
    await sync()
    await A.slots.add(plan, { title: 'from A' }, { after: first })
    await B.slots.add(plan, { title: 'from B' }, { after: first })
    await sync()
    const a = await titles(A, plan)
    expect(a).toHaveLength(3)
    expect(a[0]).toBe('first')
    expect(await titles(B, plan)).toEqual(a)
    // inserting next to the duplicated position still works
    const dupe = (await A.slots.list(plan))[1]!
    await A.slots.add(plan, { title: 'between' }, { after: dupe.id })
    expect(await titles(A, plan)).toHaveLength(4)
  })

  it('rejects an insert after a slot that is not in the plan', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    await expect(A.slots.add(plan, { title: 'x' }, { after: 'missing' })).rejects.toThrow(/not in plan/)
  })
})

describe('completion and links', () => {
  it('keeps the linked run when completion is switched off and on again', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 'benchmark' })
    const run = await A.observations.import(obs('k1'))
    await A.links.link(slot, run)
    await A.slots.setDone(slot, '2026-12-23')
    await A.slots.setDone(slot, null)
    await A.slots.setDone(slot, '2026-12-24')
    expect(await A.links.effectiveRun(slot)).toBe(run)
    expect((await A.slots.list(plan))[0]?.doneAt).toBe('2026-12-24')
  })

  it('replaces the link when another run is linked to the same slot', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    const r1 = await A.observations.import(obs('k1'))
    const r2 = await A.observations.import(obs('k2'))
    await A.links.link(slot, r1)
    await A.links.link(slot, r2)
    expect(await A.links.effectiveRun(slot)).toBe(r2)
    await A.links.unlink(slot, r2)
    expect(await A.links.effectiveRun(slot)).toBeUndefined()
  })

  it('moves a run to another slot when it is linked there', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const s1 = await A.slots.add(plan, { title: 's1' })
    const s2 = await A.slots.add(plan, { title: 's2' })
    const run = await A.observations.import(obs('k1'))
    await A.links.link(s1, run)
    await A.links.link(s2, run)
    expect(await A.links.effectiveRun(s1)).toBeUndefined()
    expect(await A.links.effectiveRun(s2)).toBe(run)
  })

  it('agrees on one run when two devices link different runs to a slot offline', async () => {
    const { A, B, sync, pause } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    const r1 = await A.observations.import(obs('k1'))
    const r2 = await A.observations.import(obs('k2'))
    await sync()
    await A.links.link(slot, r1)
    await pause(5)
    await B.links.link(slot, r2)
    await sync()
    expect(await A.links.effectiveRun(slot)).toBe(r2)
    expect(await B.links.effectiveRun(slot)).toBe(r2)
  })

  it('ignores a link whose run was removed', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.create({ goalId: 'g', title: 'p', startDay: '2026-12-01' })
    const slot = await A.slots.add(plan, { title: 's' })
    const run = await A.observations.import(obs('k1'))
    await A.links.link(slot, run)
    await A.observations.remove(run)
    expect(await A.links.effectiveRun(slot)).toBeUndefined()
  })

  it('keeps a removed run removed when the same source record is imported again', async () => {
    const { A } = twoDevices()
    const run = await A.observations.import(obs('k1'))
    await A.observations.remove(run)
    expect(await A.observations.import(obs('k1'))).toBe(run)
    expect(await A.observations.list('running')).toHaveLength(0)
  })
})

describe('plans and slots created from a template', () => {
  const input = { goalId: 'g', title: 'Rebuild', startDay: '2026-12-01' }
  it('creates a plan once however many times it is asked for', async () => {
    const { A } = twoDevices()
    const first = await A.plans.ensure('eight-week', input)
    const second = await A.plans.ensure('eight-week', input)
    expect(second).toBe(first)
  })
  it('creates a slot once and leaves a moved or edited slot alone', async () => {
    const { A } = twoDevices()
    const plan = await A.plans.ensure('t', input)
    const s1 = await A.slots.ensure(plan, 'w1_r1', { title: 'One' }, 'a0')
    const s2 = await A.slots.ensure(plan, 'w1_r2', { title: 'Two' }, 'a1')
    await A.slots.move(s2, { after: null })
    await A.slots.ensure(plan, 'w1_r1', { title: 'Changed' }, 'a5')
    await A.slots.ensure(plan, 'w1_r2', { title: 'Two' }, 'a1')
    const slots = await A.slots.list(plan)
    expect(slots.map(s => s.id)).toEqual([s2, s1])
    expect(slots.find(s => s.id === s1)?.title).toBe('One')
  })
  it('does not undo a completion marked on another device that this one had not seen', async () => {
    const { A, B, sync, pause } = twoDevices()
    const plan = await A.plans.ensure('t', input)
    const slot = await A.slots.ensure(plan, 'w1_r1', { title: 'One' }, 'a0')
    await A.slots.setDone(slot, '2026-12-02T07:00:00Z')
    await pause(10)
    await B.plans.ensure('t', input)
    await B.slots.ensure(plan, 'w1_r1', { title: 'One' }, 'a0')
    await sync()
    expect((await A.slots.list(plan))[0]!.doneAt).toBe('2026-12-02T07:00:00Z')
    expect((await B.slots.list(plan))[0]!.doneAt).toBe('2026-12-02T07:00:00Z')
  })
  it('does not bring back a slot the user deleted', async () => {
    const { A, a } = twoDevices()
    const plan = await A.plans.ensure('t', input)
    const s1 = await A.slots.ensure(plan, 'w1_r1', { title: 'One' }, 'a0')
    await a.softDelete('slot', s1)
    await A.slots.ensure(plan, 'w1_r1', { title: 'One' }, 'a0')
    expect(await A.slots.list(plan)).toEqual([])
  })
  it('converges to one plan with one copy of each slot when two devices apply the same template offline', async () => {
    const { A, B, sync } = twoDevices()
    for (const D of [A, B]) {
      const plan = await D.plans.ensure('t', input)
      await D.slots.ensure(plan, 'w1_r1', { title: 'One', detail: 'd', optional: true, scheduledDay: '2026-12-01' }, 'a0')
      await D.slots.ensure(plan, 'w1_r2', { title: 'Two' }, 'a1')
    }
    await sync()
    const plan = await A.plans.ensure('t', input)
    expect((await A.slots.list(plan)).map(s => s.title)).toEqual(['One', 'Two'])
    expect((await B.slots.list(plan)).map(s => s.title)).toEqual(['One', 'Two'])
  })
})
