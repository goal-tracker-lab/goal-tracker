import { describe, expect, it } from 'vitest'
import type { Goal, Observation } from '../src/domain.ts'
import { goalProgress, type MetricDef } from '../src/progress.ts'

const metrics: Record<string, MetricDef> = {
  pace: { key: 'pace', extract: o => (o.payload as { pace?: number }).pace },
  distance: { key: 'distance', extract: o => (o.payload as { km?: number }).km },
}
const goal = (over: Partial<Goal> = {}): Goal => ({
  id: 'g', domain: 'running', title: 't', metricKey: 'distance', direction: 'increase', target: 20, unit: 'km',
  startDay: '2026-12-01', endDay: null, status: 'active', ...over,
})
let n = 0
const obs = (day: string, payload: object, over: Partial<Observation> = {}): Observation => ({
  id: `o${++n}`, domain: 'running', kind: 'run', occurredAt: day + 'T07:00:00Z', day, source: 'x', payload, ...over,
})

describe('goal progress', () => {
  it('reports no data when nothing matches', () => {
    expect(goalProgress(goal(), [], metrics)).toEqual({ state: 'no-data' })
  })

  it('measures an increasing goal from the first reading to the target', () => {
    const p = goalProgress(goal(), [obs('2026-12-02', { km: 10 }), obs('2026-12-09', { km: 15 })], metrics)
    expect(p).toMatchObject({ state: 'in-progress', baseline: 10, latest: 15, best: 15, remaining: 5, fraction: 0.5, reached: false })
  })

  it('measures a decreasing goal', () => {
    const p = goalProgress(goal({ metricKey: 'pace', direction: 'decrease', target: 25 }),
      [obs('2026-12-02', { pace: 30 }), obs('2026-12-09', { pace: 27 })], metrics)
    expect(p).toMatchObject({ baseline: 30, latest: 27, best: 27, remaining: 2, fraction: 0.6, reached: false })
  })

  it('marks the goal reached and caps the fraction at one', () => {
    const p = goalProgress(goal(), [obs('2026-12-02', { km: 10 }), obs('2026-12-09', { km: 22 })], metrics)
    expect(p).toMatchObject({ reached: true, fraction: 1, remaining: 0 })
  })

  it('takes best by direction, not recency', () => {
    const p = goalProgress(goal(), [obs('2026-12-02', { km: 18 }), obs('2026-12-09', { km: 12 })], metrics)
    expect(p).toMatchObject({ latest: 12, best: 18 })
  })

  it('counts a goal as reached when the first reading already meets the target', () => {
    const p = goalProgress(goal({ target: 10 }), [obs('2026-12-02', { km: 12 })], metrics)
    expect(p).toMatchObject({ reached: true, fraction: 1 })
  })

  it('treats a hit goal as reached once any reading equals the target', () => {
    const p = goalProgress(goal({ direction: 'hit', target: 100 }), [obs('2026-12-02', { km: 40 }), obs('2026-12-09', { km: 100 }), obs('2026-12-10', { km: 60 })], metrics)
    expect(p).toMatchObject({ reached: true, latest: 60 })
  })

  it('ignores other domains, readings outside the goal window and readings without a value', () => {
    const p = goalProgress(goal({ endDay: '2026-12-31' }), [
      obs('2026-11-30', { km: 99 }), obs('2027-01-02', { km: 99 }), obs('2026-12-05', {}),
      obs('2026-12-06', { km: 99 }, { domain: 'cycling' }), obs('2026-12-07', { km: 8 }),
    ], metrics)
    expect(p).toMatchObject({ baseline: 8, latest: 8 })
  })

  it('does not depend on the order observations arrive in', () => {
    const a = obs('2026-12-02', { km: 10 }); const b = obs('2026-12-09', { km: 15 })
    expect(goalProgress(goal(), [b, a], metrics)).toEqual(goalProgress(goal(), [a, b], metrics))
  })

  it('tracks open-ended goals without a target', () => {
    const p = goalProgress(goal({ target: null }), [obs('2026-12-02', { km: 10 }), obs('2026-12-09', { km: 15 })], metrics)
    expect(p).toMatchObject({ latest: 15, baseline: 10, reached: false })
    expect('fraction' in p && p.fraction).toBeFalsy()
  })

  it('fails loudly for a metric nobody registered', () => {
    expect(() => goalProgress(goal({ metricKey: 'vo2max' }), [obs('2026-12-02', { km: 1 })], metrics)).toThrow(/vo2max/)
  })
})

describe('goal progress across timezones', () => {
  it('orders readings by the moment they happened, not by the text of the timestamp', () => {
    // 19:42 at -05:00 is 00:42Z on the 24th, later than 00:30Z that day.
    const p = goalProgress(goal({ startDay: '2026-12-01' }), [
      obs('2026-12-24', { km: 10 }, { occurredAt: '2026-12-24T00:30:00Z' }),
      obs('2026-12-23', { km: 15 }, { occurredAt: '2026-12-23T19:42:00-05:00' }),
    ], metrics)
    expect(p).toMatchObject({ baseline: 10, latest: 15 })
  })
})

describe('goal progress for a hit target', () => {
  it('is not reached by overshooting the target', () => {
    const p = goalProgress(goal({ direction: 'hit', target: 28 }), [obs('2026-12-02', { km: 25 }), obs('2026-12-09', { km: 30 })], metrics)
    expect(p).toMatchObject({ reached: false })
  })
})
