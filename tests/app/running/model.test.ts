import { describe, expect, it } from 'vitest'
import { createDomain } from '../../../src/domain.ts'
import { createIdFactory } from '../../../src/ids.ts'
import { createMemoryPair } from '../../../src/memory-store.ts'
import { parseHae } from '../../../src/running/hae.ts'
import { importBatch } from '../../../src/running/import.ts'
import { logManualRun } from '../../../src/running/overlay.ts'
import {
  createGoalFrom, defaultSettings, loadGoalCards, loadGoalSeries, loadPlanView, loadRunList, loadSettings, saveSettings, startPlan,
} from '../../../src/app/running/model.ts'

const make = () => {
  const { a } = createMemoryPair()
  let n = 0
  return createDomain({ store: a, ids: createIdFactory(new Uint8Array(32).fill(5)), newId: () => `n${++n}`.padEnd(21, '_') + 'A' })
}
const today = '2026-12-26'

const hae = (id: string, start: string, miles: number, bpm = 148) => ({
  data: {
    workouts: [{
      id, name: 'Indoor Run', start: `${start} 07:00:00 -0500`, end: `${start} 07:30:00 -0500`, duration: 1800,
      distance: { qty: miles, units: 'mi' }, isIndoor: true,
      heartRateData: Array.from({ length: 30 }, (_, i) => ({
        date: new Date(Date.parse(`${start}T12:00:00Z`) + i * 60_000).toISOString().replace('T', ' ').replace('.000Z', ' +0000'), Avg: bpm, units: 'count/min',
      })),
    }],
    metrics: [],
  },
})

describe('running settings', () => {
  it('start from sensible defaults and today as the plan start', async () => {
    expect(await loadSettings(make(), today)).toEqual({ maxHr: 189, restingHr: 59, planStart: today })
    expect(defaultSettings(today).planStart).toBe(today)
  })
  it('keep what was saved and merge partial saves', async () => {
    const domain = make()
    await saveSettings(domain, { maxHr: 185 })
    await saveSettings(domain, { restingHr: 55, planStart: '2026-12-01' })
    expect(await loadSettings(domain, today)).toEqual({ maxHr: 185, restingHr: 55, planStart: '2026-12-01' })
  })
  it('refuse values that would break the zone maths, and save nothing', async () => {
    const domain = make()
    await expect(saveSettings(domain, { maxHr: 90 })).rejects.toThrow(/max.*heart rate/i)
    await expect(saveSettings(domain, { maxHr: 300 })).rejects.toThrow(/max.*heart rate/i)
    await expect(saveSettings(domain, { restingHr: 20 })).rejects.toThrow(/resting/i)
    await expect(saveSettings(domain, { maxHr: 150, restingHr: 145 })).rejects.toThrow(/resting/i)
    await expect(saveSettings(domain, { planStart: '2026-13-40' })).rejects.toThrow(/date/i)
    await expect(saveSettings(domain, { maxHr: 150, restingHr: 50, planStart: 'x' })).rejects.toThrow(/date/i)
    expect(await loadSettings(domain, today)).toEqual(defaultSettings(today))
  })
  it('check a new max against the saved resting rate', async () => {
    const domain = make()
    await saveSettings(domain, { restingHr: 105 })
    await expect(saveSettings(domain, { maxHr: 110 })).rejects.toThrow(/resting/i)
  })
})

describe('run list', () => {
  it('shows runs newest first with derived numbers, and leaves out resting readings and removed runs', async () => {
    const domain = make()
    const settings = defaultSettings(today)
    await importBatch(domain, parseHae(hae('r1', '2026-12-01', 3.0)), settings)
    await importBatch(domain, parseHae(hae('r2', '2026-12-08', 3.2)), settings)
    await importBatch(domain, parseHae(hae('r3', '2026-12-15', 2.0)), settings)
    const gone = (await domain.observations.list('running')).find(o => o.day === '2026-12-15')!
    await domain.observations.remove(gone.id)
    const list = await loadRunList(domain, settings)
    expect(list.map(r => r.day)).toEqual(['2026-12-08', '2026-12-01'])
    expect(list[0]).toMatchObject({ miles: 3.2, avgHr: 148, origin: 'hae' })
    expect(list[0]!.pace).toBeCloseTo(30 / 3.2, 5)
  })
  it('includes manual treadmill logs and marks them', async () => {
    const domain = make()
    await logManualRun(domain, { key: 'a', day: '2026-12-02', seconds: 1500, miles: 2.5, overlay: { mph: 6, incline: 1 } })
    const [run] = await loadRunList(domain, defaultSettings(today))
    expect(run).toMatchObject({ origin: 'manual', miles: 2.5, day: '2026-12-02' })
  })
})

describe('goals', () => {
  const input = { title: 'Run 5 miles', metricKey: 'run.miles', target: 5, startDay: '2026-12-01' }
  it('are created for a known metric with its natural direction and unit', async () => {
    const domain = make()
    await createGoalFrom(domain, input)
    await createGoalFrom(domain, { title: 'Faster', metricKey: 'run.pace', target: 9, startDay: '2026-12-01' })
    const [miles, faster] = await domain.goals.list()
    expect(miles).toMatchObject({ domain: 'running', direction: 'increase', unit: 'mi', target: 5 })
    expect(faster).toMatchObject({ direction: 'decrease', unit: 'min/mi' })
  })
  it('refuse a blank title, an unknown metric, a bad day or a target that is not a number', async () => {
    const domain = make()
    await expect(createGoalFrom(domain, { ...input, title: '  ' })).rejects.toThrow(/name/i)
    await expect(createGoalFrom(domain, { ...input, metricKey: 'run.nonsense' })).rejects.toThrow(/measure/i)
    await expect(createGoalFrom(domain, { ...input, startDay: 'yesterday' })).rejects.toThrow(/date/i)
    await expect(createGoalFrom(domain, { ...input, target: Number.NaN })).rejects.toThrow(/target/i)
    expect(await domain.goals.list()).toHaveLength(0)
  })
  it('show progress for each goal from the runs since its start day', async () => {
    const domain = make()
    const settings = defaultSettings(today)
    await createGoalFrom(domain, input)
    await importBatch(domain, parseHae(hae('r0', '2026-11-20', 4.9)), settings)  // before the goal started
    await importBatch(domain, parseHae(hae('r1', '2026-12-08', 3.2)), settings)
    const [card] = await loadGoalCards(domain, settings)
    expect(card!.goal.title).toBe('Run 5 miles')
    expect(card!.progress).toMatchObject({ state: 'in-progress', points: 1, best: 3.2 })
    expect(card!.text).toBe('Best 3.20 mi · 1.80 mi to go')
  })
  it('say so when a goal has no runs yet and keep a goal with an unknown metric from breaking the list', async () => {
    const domain = make()
    await createGoalFrom(domain, input)
    await domain.goals.create({ domain: 'reading', title: 'Read', metricKey: 'pages', direction: 'increase', target: 10, unit: 'p', startDay: '2026-12-01' })
    const cards = await loadGoalCards(domain, defaultSettings(today))
    expect(cards.map(c => c.text)).toEqual(['No runs yet in this goal.', 'No measure is set up for this goal yet.'])
  })
})

describe('goal history', () => {
  it('lists the measured values in the goal window, oldest first, one per run', async () => {
    const domain = make()
    const settings = defaultSettings(today)
    await createGoalFrom(domain, { title: 'Run 5 miles', metricKey: 'run.miles', target: 5, startDay: '2026-12-01' })
    for (const [id, day, mi] of [['r0', '2026-11-20', 4.9], ['r2', '2026-12-15', 3.5], ['r1', '2026-12-08', 3.2]] as const) {
      await importBatch(domain, parseHae(hae(id, day, mi)), settings)
    }
    const [goal] = await domain.goals.list()
    const series = await loadGoalSeries(domain, goal!, settings)
    expect(series.map(p => p.day)).toEqual(['2026-12-08', '2026-12-15'])
    expect(series[0]!.value).toBeCloseTo(3.2, 6)
    expect(series[1]!.value).toBeCloseTo(3.5, 6)
  })
  it('is empty for a measure that is not set up', async () => {
    const domain = make()
    const id = await domain.goals.create({ domain: 'reading', title: 'Read', metricKey: 'pages', direction: 'increase', target: 10, unit: 'p', startDay: '2026-12-01' })
    expect(await loadGoalSeries(domain, (await domain.goals.get(id))!, defaultSettings(today))).toEqual([])
  })
})

describe('plan', () => {
  it('is absent until it is started, then lists every session by week', async () => {
    const domain = make()
    expect(await loadPlanView(domain, defaultSettings(today), today)).toEqual({ state: 'none' })
    await startPlan(domain, '2026-12-21')
    const view = await loadPlanView(domain, defaultSettings(today), '2026-12-26')
    expect(view.state).toBe('active')
    if (view.state !== 'active') return
    expect(view.weeks).toHaveLength(8)
    expect(view.currentWeek).toBe(1)
    expect(view.weeks.flatMap(w => w.sessions).length).toBeGreaterThan(16)
    expect(view.weeks[0]!.sessions[0]).toMatchObject({ done: false, run: undefined })
  })
  it('starting twice does not duplicate anything', async () => {
    const domain = make()
    await startPlan(domain, '2026-12-21')
    const first = await loadPlanView(domain, defaultSettings(today), today)
    await startPlan(domain, '2026-12-21')
    const second = await loadPlanView(domain, defaultSettings(today), today)
    expect(second).toEqual(first)
  })
  it('reports which run a session was linked to', async () => {
    const domain = make()
    await startPlan(domain, '2026-12-21')
    await importBatch(domain, parseHae(hae('r1', '2026-12-22', 3.0)), defaultSettings(today))
    const run = (await domain.observations.list('running'))[0]!
    const view = await loadPlanView(domain, defaultSettings(today), today)
    if (view.state !== 'active') throw new Error('plan should be active')
    const session = view.weeks[0]!.sessions[0]!
    await domain.links.link(session.id, run.id)
    const after = await loadPlanView(domain, defaultSettings(today), today)
    if (after.state !== 'active') throw new Error('plan should be active')
    expect(after.weeks[0]!.sessions[0]!.run).toMatchObject({ id: run.id, day: '2026-12-22' })
  })
})
