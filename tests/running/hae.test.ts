import { describe, expect, it } from 'vitest'
import { parseHae } from '../../src/running/hae.ts'

const START = '2026-12-01 07:00:00 -0500'
const END = '2026-12-01 07:30:00 -0500'
const startMs = Date.parse('2026-12-01T12:00:00Z')

/** A workout shaped like the Health Auto Export v2 documentation. */
const workout = (over: Record<string, unknown> = {}) => ({
  id: 'ABCDEF01-2345-6789-ABCD-EF0123456789', name: 'Running', start: START, end: END, duration: 1800,
  location: 'Outdoor', distance: { qty: 3.1, units: 'mi' }, activeEnergyBurned: { qty: 320, units: 'kcal' },
  ...over,
})
const payload = (workouts: unknown[], metrics: unknown[] = []) => ({ data: { workouts, metrics } })
const minute = (i: number) => new Date(startMs + i * 60_000).toISOString().replace('T', ' ').replace('.000Z', ' +0000')
const hrMinutes = (n: number, bpm = 150) => Array.from({ length: n }, (_, i) => ({ date: minute(i), Min: bpm - 2, Avg: bpm, Max: bpm + 2, units: 'count/min' }))
const steps = (from: number, n: number, qty = 170) => Array.from({ length: n }, (_, i) => ({ date: minute(from + i), qty, units: 'count', source: 'Watch' }))

describe('parseHae: runs', () => {
  it('reads a run with distance, energy, timing and the day as written', () => {
    const batch = parseHae(payload([workout()]))
    expect(batch.ignored).toBe(0)
    expect(batch.runs).toHaveLength(1)
    expect(batch.runs[0]).toMatchObject({
      sourceKey: 'hae:abcdef01-2345-6789-abcd-ef0123456789', origin: 'hae', start: startMs, end: startMs + 1800_000,
      day: '2026-12-01', seconds: 1800, indoor: false, energy: 320,
    })
    expect(batch.runs[0]!.miles).toBeCloseTo(3.1, 6)
  })
  it('converts kilometres and kilojoules', () => {
    const r = parseHae(payload([workout({ distance: { qty: 5, units: 'km' }, activeEnergyBurned: { qty: 418.4, units: 'kJ' } })])).runs[0]!
    expect(r.miles).toBeCloseTo(3.106856, 5)
    expect(r.energy).toBeCloseTo(100, 6)
  })
  it('recognises the names Health Auto Export has used for runs, including underscore spellings', () => {
    for (const name of ['Running', 'Outdoor Run', 'Indoor Run', 'Outdoor_Run', 'indoor_run', 'Trail Run']) {
      expect(parseHae(payload([workout({ name })])).runs, name).toHaveLength(1)
    }
  })
  it('reports skipped workout types instead of dropping them silently', () => {
    const batch = parseHae(payload([workout({ name: 'Cycling', id: 'c1' }), workout({ name: 'Outdoor_Ausführen', id: 'c2' }), workout({ name: 'Cycling', id: 'c3' })]))
    expect(batch.runs).toEqual([])
    expect(batch.skippedTypes).toEqual({ cycling: 2, 'outdoor ausführen': 1 })
  })
  it('knows indoor from isIndoor, then location, then the name', () => {
    expect(parseHae(payload([workout({ isIndoor: true, location: 'Outdoor' })])).runs[0]!.indoor).toBe(true)
    expect(parseHae(payload([workout({ location: 'Indoor' })])).runs[0]!.indoor).toBe(true)
    expect(parseHae(payload([workout({ location: undefined, name: 'Indoor Run' })])).runs[0]!.indoor).toBe(true)
    expect(parseHae(payload([workout({ location: undefined })])).runs[0]!.indoor).toBeUndefined()
  })
  it('counts as ignored a run it cannot trust: no id, bad dates, end before start, impossible duration', () => {
    const bad = [{ id: undefined }, { id: ' ' }, { start: 'yesterday' }, { end: START }, { duration: 0 }, { duration: 200_000 }]
    const batch = parseHae(payload(bad.map((b, i) => workout({ id: `x${i}`, ...b }))))
    expect(batch.runs).toEqual([])
    expect(batch.ignored).toBe(bad.length)
  })
  it('skips runs before the since day', () => {
    const batch = parseHae(payload([workout()]), '2026-12-02')
    expect(batch.runs).toEqual([])
    expect(batch.ignored).toBe(1)
  })
  it('rejects a file that is not a Health Auto Export v2 export', () => {
    expect(() => parseHae({ hello: 1 })).toThrow(/Health Auto Export/)
    expect(() => parseHae(null)).toThrow(/Health Auto Export/)
  })
})

describe('parseHae: heart rate', () => {
  it('reads per-minute buckets, marks the run as minute-bucketed, and keeps the bucket before the start', () => {
    const early = { date: minute(-1), Min: 80, Avg: 88, Max: 95, units: 'count/min' }
    const r = parseHae(payload([workout({ heartRateData: [early, ...hrMinutes(30)] })])).runs[0]!
    expect(r.minuteBuckets).toBe(true)
    expect(r.traces.hr[0]).toEqual({ t: -60, bpm: 88 })
    expect(r.traces.hr).toHaveLength(31)
    expect(r.traces.hr.at(-1)!.t).toBe(29 * 60)
  })
  it('treats readings that are not on whole minutes as per-sample data', () => {
    const odd = Array.from({ length: 5 }, (_, i) => ({ date: '2026-12-01 07:00:0' + (i + 1) + ' -0500', Avg: 140 + i, units: 'count/min' }))
    const r = parseHae(payload([workout({ heartRateData: odd })])).runs[0]!
    expect(r.minuteBuckets).toBe(false)
    expect(r.traces.hr.map(p => p.t)).toEqual([1, 2, 3, 4, 5])
  })
  it('drops readings after the end and ones with a bad value or unit', () => {
    const data = [
      { date: minute(0), Avg: 150, units: 'count/min' }, { date: minute(31), Avg: 150, units: 'count/min' },
      { date: minute(1), Avg: 15, units: 'count/min' }, { date: minute(2), Avg: 150, units: 'kg' },
    ]
    expect(parseHae(payload([workout({ heartRateData: data })])).runs[0]!.traces.hr).toEqual([{ t: 0, bpm: 150 }])
  })
  it('keeps recovery readings up to the shared recovery window, relative to the end', () => {
    const rec = [60, 120, 240, 400].map(s => ({ date: new Date(startMs + 1800_000 + s * 1000).toISOString().replace('T', ' ').replace('.000Z', ' +0000'), Avg: 130, Min: 130, Max: 130, units: 'count/min' }))
    expect(parseHae(payload([workout({ heartRateRecovery: rec })])).runs[0]!.traces.recovery.map(p => p.t)).toEqual([60, 120, 240])
  })
  it('takes average and maximum from the summary fields when present', () => {
    const r = parseHae(payload([workout({ avgHeartRate: { qty: 148, units: 'count/min' }, maxHeartRate: { qty: 171, units: 'count/min' } })])).runs[0]!
    expect([r.avg, r.max]).toEqual([148, 171])
    const nested = parseHae(payload([workout({ heartRate: { avg: { qty: 140, units: 'count/min' }, max: { qty: 165, units: 'count/min' } } })])).runs[0]!
    expect([nested.avg, nested.max]).toEqual([140, 165])
  })
})

describe('parseHae: cadence', () => {
  it('uses stepCadence when the file gives it', () => {
    expect(parseHae(payload([workout({ stepCadence: { qty: 162, units: 'count/min' } })])).runs[0]!.cadence).toBe(162)
  })
  it('estimates cadence from step buckets when they cover the run, whatever the heart-rate resolution', () => {
    const perSample = Array.from({ length: 5 }, (_, i) => ({ date: '2026-12-01 07:00:0' + (i + 1) + ' -0500', Avg: 140, units: 'count/min' }))
    const r = parseHae(payload([workout({ heartRateData: perSample, stepCount: steps(0, 30) })])).runs[0]!
    expect(r.minuteBuckets).toBe(false)
    expect(r.cadence).toBeCloseTo((170 * 30 * 60) / 1800, 6)
  })
  it('counts the clock-minute bucket that began before the workout, but not one that ended before it', () => {
    const at = (clock: string, qty: number) => ({ date: `2026-12-01 ${clock} -0500`, qty, units: 'count' })
    const odd = { start: '2026-12-01 07:00:23 -0500', end: '2026-12-01 07:30:23 -0500' }
    const buckets = [at('06:59:00', 120), at('07:00:00', 20), ...Array.from({ length: 29 }, (_, i) => at(`07:${String(i + 1).padStart(2, '0')}:00`, 170))]
    const r = parseHae(payload([workout({ ...odd, stepCount: buckets })])).runs[0]!
    expect(r.cadence).toBeCloseTo(((20 + 170 * 29) * 60) / 1800, 6)
  })
  it('does not count a bucket that ended exactly as the run began', () => {
    const r = parseHae(payload([workout({ stepCount: [...steps(-1, 1, 120), ...steps(0, 29)] })])).runs[0]!
    expect(r.cadence).toBeCloseTo((170 * 29 * 60) / 1800, 6)
  })
  it('keeps one copy of a workout the file lists twice, the one with more heart-rate readings', () => {
    const batch = parseHae(payload([workout({ heartRateData: hrMinutes(3) }), workout({ heartRateData: hrMinutes(10) })]))
    expect(batch.runs).toHaveLength(1)
    expect(batch.runs[0]!.traces.hr).toHaveLength(10)
  })
  it('gives no estimate when the step buckets cover less than 80% of the run', () => {
    expect(parseHae(payload([workout({ stepCount: steps(0, 10) })])).runs[0]!.cadence).toBeUndefined()
  })
  it('needs at least 80% of the run’s minutes: 23 of 30 is not enough, 24 is', () => {
    expect(parseHae(payload([workout({ stepCount: steps(0, 23) })])).runs[0]!.cadence).toBeUndefined()
    expect(parseHae(payload([workout({ stepCount: steps(0, 24) })])).runs[0]!.cadence).toBeDefined()
  })
  it('does not count a bucket that starts at the end of the run', () => {
    const r = parseHae(payload([workout({ stepCount: [...steps(0, 29), ...steps(30, 1, 500)] })])).runs[0]!
    expect(r.cadence).toBeCloseTo((170 * 29 * 60) / 1800, 6)
  })
  it('ignores step buckets with the wrong unit, and takes the larger of two sources for one minute', () => {
    const wrong = steps(0, 30).map(s => ({ ...s, units: 'km' }))
    expect(parseHae(payload([workout({ stepCount: wrong })])).runs[0]!.cadence).toBeUndefined()
    const doubled = [...steps(0, 30, 170), ...steps(0, 30, 150)]
    expect(parseHae(payload([workout({ stepCount: doubled })])).runs[0]!.cadence).toBeCloseTo((170 * 30 * 60) / 1800, 6)
  })
})

describe('parseHae: resting heart rate', () => {
  const rhr = (date: string, qty: number) => ({ date, qty, source: 'Watch' })
  it('reads the daily readings and keeps the newest per day', () => {
    const batch = parseHae(payload([], [{ name: 'resting_heart_rate', units: 'count/min', data: [
      rhr('2026-12-01 00:05:00 -0500', 52), rhr('2026-12-01 11:00:00 -0500', 54), rhr('2026-12-02 00:05:00 -0500', 51),
    ] }]))
    expect(batch.restingDays).toEqual([
      { day: '2026-12-01', rhr: 54, t: Date.parse('2026-12-01T16:00:00Z') },
      { day: '2026-12-02', rhr: 51, t: Date.parse('2026-12-02T05:05:00Z') },
    ])
  })
  it('respects since and ignores other metrics and bad values', () => {
    const batch = parseHae(payload([], [
      { name: 'step_count', units: 'count', data: [rhr('2026-12-03 00:00:00 -0500', 9000)] },
      { name: 'resting_heart_rate', units: 'count/min', data: [rhr('2026-11-30 00:05:00 -0500', 50), rhr('2026-12-03 00:05:00 -0500', 5)] },
    ]), '2026-12-01')
    expect(batch.restingDays).toEqual([])
  })
})
