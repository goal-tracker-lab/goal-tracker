import { describe, expect, it } from 'vitest'
import { boundsFor, estimateZones, recoveryDrops, steadyMetrics, zone, zoneBounds, type RunFacts } from '../../src/running/metrics.ts'
import type { Point } from '../../src/running/traces.ts'

const every = (seconds: number, from: number, to: number, bpm: (t: number) => number): Point[] =>
  Array.from({ length: Math.floor((to - from) / seconds) + 1 }, (_, i) => ({ t: from + i * seconds, bpm: bpm(from + i * seconds) }))
const run = (over: Partial<RunFacts> = {}): RunFacts => ({ seconds: 1800, elapsed: 1800, hr: [], recovery: [], ...over })
const bounds = zoneBounds(189, 59)

describe('zones', () => {
  it('derives the four cut-offs from max and resting heart rate', () => {
    expect(bounds).toEqual([137, 150, 163, 176])
  })
  it('counts how many cut-offs a reading has reached', () => {
    expect([100, 137, 149, 150, 175, 176, 200].map(b => zone(b, bounds))).toEqual([0, 1, 1, 2, 3, 4, 4])
  })
  it('lets manual bounds win, and ignores an implausible resting rate', () => {
    expect(boundsFor({ maxHr: 189, restingHr: 59, planStart: '2026-12-01', manual: [1, 2, 3, 4] }, 50)).toEqual([1, 2, 3, 4])
    expect(boundsFor({ maxHr: 189, restingHr: 59, planStart: '2026-12-01' }, 250)).toEqual(bounds)
    expect(boundsFor({ maxHr: 189, restingHr: 59, planStart: '2026-12-01' }, 50)).toEqual(zoneBounds(189, 50))
  })
  it('sums time per zone and reports what it could not classify', () => {
    const z = estimateZones(run({ seconds: 700, elapsed: 700, hr: every(5, 0, 600, () => 155) }), bounds)
    expect(z.values).toEqual([0, 0, 600, 0, 0])
    expect(z.unclassified).toBe(100)
    expect(z.pct2).toBe(0)
  })
  it('counts only the time inside the run', () => {
    const hr = [{ t: -10, bpm: 155 }, { t: 10, bpm: 120 }, { t: 30, bpm: 120 }, { t: 50, bpm: 120 }, { t: 70, bpm: 120 }, { t: 90, bpm: 155 }, { t: 110, bpm: 155 }]
    expect(estimateZones(run({ seconds: 100, elapsed: 100, hr }), bounds).values).toEqual([80, 0, 20, 0, 0])
  })
  it('does not count a gap longer than the sampling allows', () => {
    const z = estimateZones(run({ seconds: 100, elapsed: 100, hr: [{ t: 0, bpm: 155 }, { t: 60, bpm: 155 }] }), bounds)
    expect(z.covered).toBe(0)
    const buckets = estimateZones(run({ seconds: 100, elapsed: 100, minuteBuckets: true, hr: [{ t: 0, bpm: 155 }, { t: 60, bpm: 155 }] }), bounds)
    expect(buckets.covered).toBe(60)
  })
  it('prefers zone times recorded by the source', () => {
    const z = estimateZones(run({ seconds: 1000, recordedZones: [100, 200, 300, 200, 100] }), bounds)
    expect(z.values).toEqual([100, 200, 300, 200, 100])
    expect(z.unclassified).toBe(100)
  })
})

describe('steady-window metrics', () => {
  const overlay = { mph: 6, incline: 1, steadyFrom: 300, steadyTo: 1500 }
  it('reports average, drift and efficiency for a steady stretch', () => {
    const r = run({ hr: every(5, 0, 1800, t => (t < 900 ? 150 : 156)) })
    const m = steadyMetrics(r, overlay)
    expect(m.state).toBe('ready')
    if (m.state === 'ready') {
      expect(m.avg).toBeCloseTo(153, 5)
      expect(m.drift).toBeCloseTo(4, 5)
      expect(m.efficiency).toBeCloseTo((6 * 1609.344) / 60 / 153, 5)
    }
  })
  it('says what is missing instead of returning nothing', () => {
    expect(steadyMetrics(run(), { ...overlay, mph: undefined })).toEqual({ state: 'unavailable', reason: 'missing-inputs' })
    expect(steadyMetrics(run(), { ...overlay, steadyFrom: undefined })).toEqual({ state: 'unavailable', reason: 'missing-inputs' })
  })
  it('rejects a window that is too short or outside the run', () => {
    const r = run({ hr: every(5, 0, 1800, () => 150) })
    expect(steadyMetrics(r, { ...overlay, steadyFrom: 300, steadyTo: 800 })).toEqual({ state: 'unavailable', reason: 'window-invalid' })
    expect(steadyMetrics(r, { ...overlay, steadyTo: 1900 })).toEqual({ state: 'unavailable', reason: 'window-invalid' })
    expect(steadyMetrics(r, { ...overlay, steadyFrom: -5 })).toEqual({ state: 'unavailable', reason: 'window-invalid' })
  })
  it('explains that a run with pauses cannot be trusted, with the pause length', () => {
    const r = run({ seconds: 1768, elapsed: 1800, hr: every(5, 0, 1800, () => 150) })
    expect(steadyMetrics(r, overlay)).toEqual({ state: 'unavailable', reason: 'paused', pausedSeconds: 32 })
    expect(steadyMetrics(run({ seconds: 1797, elapsed: 1800, hr: every(5, 0, 1800, () => 150) }), overlay).state).toBe('ready')
    expect(steadyMetrics(run({ seconds: 1796, elapsed: 1800, hr: every(5, 0, 1800, () => 150) }), overlay)).toMatchObject({ reason: 'paused' })
  })
  it('needs heart rate for most of each half', () => {
    const r = run({ hr: every(5, 0, 800, () => 150) })
    expect(steadyMetrics(r, overlay)).toEqual({ state: 'unavailable', reason: 'sparse-hr' })
  })
})

describe('recovery', () => {
  const elapsed = 1800
  it('measures the drop at one and two minutes from the last reading', () => {
    const r = run({ hr: [{ t: 1795, bpm: 170 }], recovery: [{ t: 58, bpm: 150 }, { t: 119, bpm: 135 }] })
    expect(recoveryDrops(r)).toEqual([20, 35])
    void elapsed
  })
  it('accepts a recovery reading up to ten seconds from the mark, and no further', () => {
    const last = [{ t: 1800, bpm: 170 }]
    expect(recoveryDrops(run({ hr: last, recovery: [{ t: 70, bpm: 150 }] }))[0]).toBe(20)
    expect(recoveryDrops(run({ hr: last, recovery: [{ t: 71, bpm: 150 }] }))[0]).toBeUndefined()
    expect(recoveryDrops(run({ hr: last, recovery: [{ t: 50, bpm: 150 }] }))[0]).toBe(20)
    expect(recoveryDrops(run({ hr: last, recovery: [{ t: 49, bpm: 150 }] }))[0]).toBeUndefined()
  })
  it('picks the reading closest to the mark', () => {
    expect(recoveryDrops(run({ hr: [{ t: 1800, bpm: 170 }], recovery: [{ t: 55, bpm: 100 }, { t: 61, bpm: 150 }] }))[0]).toBe(20)
  })
  it('gives nothing when the run did not end at the last reading', () => {
    const r = run({ hr: [{ t: 1000, bpm: 170 }], recovery: [{ t: 60, bpm: 150 }] })
    expect(recoveryDrops(r)).toEqual([undefined, undefined])
  })
  it('uses recorded drops first, and only those for minute buckets', () => {
    expect(recoveryDrops(run({ drop1: 22, hr: [{ t: 1800, bpm: 170 }], recovery: [{ t: 120, bpm: 140 }] }))).toEqual([22, 30])
    expect(recoveryDrops(run({ minuteBuckets: true, drop1: 5, hr: [{ t: 1800, bpm: 170 }], recovery: [{ t: 60, bpm: 100 }] }))).toEqual([5, undefined])
  })
})
