import { describe, expect, it } from 'vitest'
import { createDomain } from '../../src/domain.ts'
import { createIdFactory } from '../../src/ids.ts'
import { createMemoryPair } from '../../src/memory-store.ts'
import { goalProgress } from '../../src/progress.ts'
import { importBatch } from '../../src/running/import.ts'
import { loadRunObservations, runMetrics } from '../../src/running/goals.ts'
import { setOverlay } from '../../src/running/overlay.ts'
import type { RunRecord } from '../../src/running/batch.ts'

const settings = { maxHr: 189, restingHr: 59, planStart: '2026-12-01' }
const hr = (level: (t: number) => number) => Array.from({ length: 361 }, (_, i) => ({ t: i * 5, bpm: level(i * 5) }))
const record = (day: string, over: Partial<RunRecord> = {}): RunRecord => {
  const start = Date.parse(day + 'T12:00:00Z')
  return { sourceKey: 'hae:' + day, origin: 'hae', start, end: start + 1800_000, day, seconds: 1800, miles: 3,
    traces: { hr: hr(() => 150), recovery: [{ t: 60, bpm: 125 }] }, ...over }
}
function setup() {
  const pair = createMemoryPair()
  const domain = createDomain({ store: pair.a, ids: createIdFactory(new Uint8Array(32).fill(2)) })
  return { domain }
}
const goal = (over = {}) => ({
  id: 'g', domain: 'running', title: 't', metricKey: 'run.miles', direction: 'increase' as const, target: 6, unit: 'mi',
  startDay: '2026-12-01', endDay: null, status: 'active' as const, ...over,
})

describe('running goals: corrections and duplicates', () => {
  it('uses the distance the user corrected on the run for distance and pace', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [record('2026-12-02', { miles: 3, seconds: 1800 })] }, settings)
    const [run] = await domain.observations.list('running')
    await setOverlay(domain, run!.id, { miles: 3.5 })
    const observations = await loadRunObservations(domain, settings)
    expect(goalProgress(goal(), observations, runMetrics)).toMatchObject({ latest: 3.5 })
    expect(goalProgress(goal({ metricKey: 'run.pace', direction: 'decrease', target: 8 }), observations, runMetrics)).toMatchObject({ latest: 1800 / 60 / 3.5 })
  })

  it('counts a day once when it has several resting readings', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [{ day: '2026-12-02', rhr: 60, t: 1 }, { day: '2026-12-02', rhr: 54, t: 2 }], runs: [] }, settings)
    const p = goalProgress(goal({ metricKey: 'run.restingHr', direction: 'decrease', target: 50 }), await loadRunObservations(domain, settings), runMetrics)
    expect(p).toMatchObject({ points: 1, latest: 54 })
  })
})

describe('running goals', () => {
  it('tracks distance toward a target over imported runs', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [record('2026-12-02', { miles: 3 }), record('2026-12-09', { miles: 4.5 })] }, settings)
    const p = goalProgress(goal(), await loadRunObservations(domain, settings), runMetrics)
    expect(p).toMatchObject({ state: 'in-progress', baseline: 3, latest: 4.5, best: 4.5, fraction: 0.5 })
  })

  it('tracks pace in minutes per mile for a decreasing goal', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [record('2026-12-02', { miles: 3, seconds: 1800 }), record('2026-12-09', { miles: 3.2, seconds: 1800 })] }, settings)
    const p = goalProgress(goal({ metricKey: 'run.pace', direction: 'decrease', target: 8 }), await loadRunObservations(domain, settings), runMetrics)
    expect(p).toMatchObject({ baseline: 10, latest: 1800 / 60 / 3.2 })
  })

  it('tracks the benchmark: steady average heart rate falls from week one to week eight', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [
      record('2026-12-02', { traces: { hr: hr(() => 160), recovery: [] } }),
      record('2027-01-20', { traces: { hr: hr(() => 150), recovery: [] } }),
    ] }, settings)
    for (const o of await domain.observations.list('running')) {
      await setOverlay(domain, o.id, { mph: 6, incline: 1, steadyFrom: 300, steadyTo: 1500 })
    }
    const p = goalProgress(goal({ metricKey: 'run.steadyAvgHr', direction: 'decrease', target: 150, startDay: '2026-12-01' }),
      await loadRunObservations(domain, settings), runMetrics)
    expect(p).toMatchObject({ baseline: 160, latest: 150, reached: true })
  })

  it('ignores a run whose steady window cannot be trusted rather than inventing a number', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [record('2026-12-02', { seconds: 1700 })] }, settings)
    const [run] = await domain.observations.list('running')
    await setOverlay(domain, run!.id, { mph: 6, incline: 1, steadyFrom: 300, steadyTo: 1500 })
    const p = goalProgress(goal({ metricKey: 'run.steadyAvgHr', direction: 'decrease', target: 150 }), await loadRunObservations(domain, settings), runMetrics)
    expect(p).toEqual({ state: 'no-data' })
  })

  it('tracks resting heart rate from the daily readings and recovery from runs', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [{ day: '2026-12-02', rhr: 58, t: 1 }, { day: '2026-12-09', rhr: 54, t: 2 }],
      runs: [record('2026-12-02', { traces: { hr: [...hr(() => 150)], recovery: [{ t: 60, bpm: 130 }] } })] }, settings)
    const observations = await loadRunObservations(domain, settings)
    expect(goalProgress(goal({ metricKey: 'run.restingHr', direction: 'decrease', target: 50 }), observations, runMetrics))
      .toMatchObject({ baseline: 58, latest: 54, best: 54 })
    const rec = goalProgress(goal({ metricKey: 'run.recovery1', direction: 'increase', target: 30 }), observations, runMetrics)
    expect(rec).toMatchObject({ latest: 20 })
  })

  it('measures time in zone 2 as a share of classified time', async () => {
    const { domain } = setup()
    await importBatch(domain, { ignored: 0, restingDays: [], runs: [record('2026-12-02', { traces: { hr: hr(t => (t < 900 ? 140 : 130)), recovery: [] } })] }, settings)
    const p = goalProgress(goal({ metricKey: 'run.pctZone2', target: 80 }), await loadRunObservations(domain, settings), runMetrics)
    expect(p).toMatchObject({ latest: 50 })
  })
})
