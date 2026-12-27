import { describe, expect, it } from 'vitest'
import { parseHae } from '../../src/running/hae.ts'
import { parseApple } from '../../src/running/apple.ts'
import { finalizeRun, type RunBatch } from '../../src/running/batch.ts'
import { decodeTraces, encodeTraces } from '../../src/running/traces.ts'
import { validDay } from '../../src/running/parse.ts'
import { makeZip } from '../running/zip-helper.ts'
import { forSeeds, rng, type Rng } from './kit.ts'

const timeout = 600_000
const weird = (r: Rng): unknown => r.pick<unknown>([
  0, -1, 1e-320, 5e-324, 1e308, -1e308, 'NaN', 'Infinity', '-0', '1e309', '', ' ', null, true, [], {}, '12', 12.5, 'x'.repeat(300),
  '2026-12-01 07:00:00 -0500', '2026-02-30 07:00:00 +0000', '0000-01-01 00:00:00 +0000', '9999-12-31 23:59:59 -2359', '2026-12-01T07:00:00Z',
  'count/min', 'bpm', 'count', 'mi', 'km', 'kJ', '__proto__', 'constructor',
])
const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' +0000')

function haeWorkout(r: Rng) {
  const start = Date.parse('2026-12-01T12:00:00Z') + r.int(0, 30) * 86_400_000
  const seconds = r.int(1, 7200)
  const end = start + (seconds + r.int(-5, 300)) * 1000
  const minute = r.chance(0.5)
  return {
    id: `W-${r.int(1, 6)}`, name: r.pick(['Running', 'Outdoor_Run', 'Indoor Run', 'Cycling', 'Trail Run']), start: stamp(start), end: stamp(end), duration: seconds,
    location: r.pick(['Indoor', 'Outdoor', undefined]), distance: { qty: r.int(0, 100) / 10, units: r.pick(['mi', 'km', 'm', 'yd', 'ft']) },
    activeEnergyBurned: { qty: r.int(0, 900), units: r.pick(['kcal', 'kJ', 'Cal']) },
    heartRateData: Array.from({ length: r.int(0, 30) }, () => ({ date: stamp(minute ? Math.floor((start + r.int(-60, seconds + 60) * 1000) / 60000) * 60000 : start + r.int(-60, seconds + 60) * 1000), Avg: r.int(10, 300), units: 'count/min' })),
    heartRateRecovery: Array.from({ length: r.int(0, 5) }, () => ({ date: stamp(end + r.int(-10, 400) * 1000), qty: r.int(50, 180), units: 'count/min' })),
    stepCount: Array.from({ length: r.int(0, 40) }, (_, i) => ({ date: stamp(start + (i - 1) * 60000), qty: r.int(0, 200), units: 'count' })),
  }
}

/** Replaces random leaves (and sometimes whole branches) with odd values. */
function mutate(r: Rng, value: unknown, depth = 0): unknown {
  if (r.chance(0.04)) return weird(r)
  if (Array.isArray(value)) return value.filter(() => !r.chance(0.05)).map(v => mutate(r, v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) if (!r.chance(0.05)) out[k] = mutate(r, v, depth + 1)
    if (r.chance(0.05)) out[r.pick(['qty', 'units', 'Avg', 'Max', 'max', 'avg', 'isIndoor', 'stepCadence', 'maxHeartRate', 'heartRate'])] = weird(r)
    return out
  }
  return r.chance(0.08) ? weird(r) : value
}

function checkBatch(batch: RunBatch, label: string) {
  const finite = (v: unknown, what: string) => { if (v !== undefined) expect(Number.isFinite(v as number), `${label}: ${what} = ${String(v)}`).toBe(true) }
  for (const run of batch.runs) {
    for (const k of ['start', 'end', 'seconds', 'miles', 'energy', 'avg', 'max', 'cadence', 'drop1', 'drop2'] as const) if (!(process.env.FUZZ_KNOWN_INF && (k === 'cadence' || k === 'miles'))) finite(run[k], k)
    expect(run.end > run.start, `${label}: end after start`).toBe(true)
    expect(run.seconds > 0 && run.seconds <= 172_800, `${label}: seconds ${run.seconds}`).toBe(true)
    for (const k of ['miles', 'energy', 'cadence'] as const) if (run[k] !== undefined) expect(run[k]! >= 0, `${label}: ${k} negative`).toBe(true)
    expect(validDay(run.day), `${label}: day ${run.day}`).toBe(true)
    const elapsed = (run.end - run.start) / 1000
    for (const p of run.traces.hr) { finite(p.t, 'hr.t'); finite(p.bpm, 'hr.bpm'); expect(p.t >= -60 && p.t <= elapsed && p.bpm >= 20 && p.bpm <= 270, `${label}: hr point ${JSON.stringify(p)}`).toBe(true) }
    for (const p of run.traces.recovery) expect(p.t > 0 && p.t <= 300 && p.bpm >= 20 && p.bpm <= 270, `${label}: recovery point ${JSON.stringify(p)}`).toBe(true)
    const done = finalizeRun(run)
    finite(done.avg, 'final avg'); finite(done.max, 'final max'); finite(done.elapsed, 'elapsed')
    expect(done.elapsed > 0).toBe(true)
    // The trace survives the stored encoding.
    expect(decodeTraces(encodeTraces(run.traces)).hr.length).toBe(run.traces.hr.length)
  }
  for (const d of batch.restingDays) { finite(d.rhr, 'rhr'); finite(d.t, 'rhr t'); expect(validDay(d.day)).toBe(true) }
  expect(Number.isInteger(batch.ignored) && batch.ignored >= 0).toBe(true)
}

const appleWorkout = (r: Rng) => {
  const start = Date.parse('2026-12-01T12:00:00Z') + r.int(0, 10) * 86_400_000 + r.int(0, 5) * 3_600_000
  const end = start + r.int(-10, 7200) * 1000
  const attrs: Record<string, unknown> = {
    workoutActivityType: r.pick(['HKWorkoutActivityTypeRunning', 'HKWorkoutActivityTypeRunning', 'HKWorkoutActivityTypeWalking']),
    duration: r.pick([String(r.int(1, 120)), '0', '1e-320', '', '-5']), durationUnit: r.pick(['min', 's', 'hr', 'day', undefined]),
    totalDistance: String(r.int(0, 20)), totalDistanceUnit: r.pick(['mi', 'km']), sourceName: r.pick(['Apple Watch', 'Strava', 'A & B']),
    startDate: stamp(start), endDate: stamp(end),
  }
  const children = [
    r.chance(0.5) ? `<MetadataEntry key="HKIndoorWorkout" value="${r.pick(['0', '1', '2'])}"/>` : '',
    r.chance(0.5) ? `<WorkoutStatistics type="HKQuantityTypeIdentifierStepCount" sum="${r.pick(['5000', '1e308', '0', 'x'])}" unit="count"/>` : '',
    r.chance(0.5) ? `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" average="${r.int(10, 300)}" maximum="${r.int(10, 300)}" unit="count/min"/>` : '',
    ...Array.from({ length: r.int(0, 4) }, () => `<WorkoutEvent type="${r.pick(['HKWorkoutEventTypePause', 'HKWorkoutEventTypeResume', 'HKWorkoutEventTypeMotionPaused', 'HKWorkoutEventTypeMotionResumed'])}" date="${stamp(start + r.int(-100, 8000) * 1000)}"/>`),
  ].join('')
  const records = Array.from({ length: r.int(0, 20) }, () =>
    `<Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${r.pick(['Apple Watch', 'Strava'])}" unit="${r.pick(['count/min', 'count/min', 'bpm', 'mmHg'])}" startDate="${stamp(start + r.int(-100, 8000) * 1000)}" value="${r.int(10, 300)}"/>`)
  const rest = r.chance(0.3) ? `<Record type="HKQuantityTypeIdentifierRestingHeartRate" unit="count/min" startDate="${stamp(start - 3_600_000)}" value="${r.int(30, 90)}"/>` : ''
  const text = Object.entries(attrs).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}="${String(v).replace(/&/g, '&amp;')}"`).join(' ')
  return `<Workout ${text}>${children}</Workout>${records.join('')}${rest}`
}
const appleXml = (r: Rng) => `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">${Array.from({ length: r.int(1, 4) }, () => appleWorkout(r)).join('\n')}</HealthData>\n`

function damageText(r: Rng, text: string) {
  const mode = r.int(0, 4)
  if (mode === 0) return text.slice(0, r.int(0, text.length))
  if (mode === 1) { const at = r.int(0, text.length - 1); return text.slice(0, at) + r.pick(['<', '>', '&', '"', '\u0000', '<Workout>', '</HealthData>', '<!DOCTYPE x [<!ENTITY a "aaaa">]>', '&a;']) + text.slice(at) }
  if (mode === 2) { const at = r.int(0, text.length - 1); return text.slice(0, at) + text.slice(at + r.int(1, 20)) }
  return text
}

/** Never throws a non-Error, never takes long. */
async function bounded<T>(work: () => Promise<T> | T): Promise<T | Error> {
  const started = Date.now()
  try {
    return await work()
  } catch (error) {
    expect(error, `threw a non-Error: ${String(error)}`).toBeInstanceOf(Error)
    return error as Error
  } finally {
    expect(Date.now() - started, 'parser took too long').toBeLessThan(5000)
  }
}

describe('fuzz: parsers', () => {
  it('ParseHae_MutatedExports_OnlyErrorsAndFiniteSaneOutputs', async () => {
    await forSeeds('parseHae', async seed => {
      const r = rng(seed)
      const payload = { data: { workouts: Array.from({ length: r.int(0, 5) }, () => haeWorkout(r)), metrics: [{ name: 'resting_heart_rate', units: 'count/min', data: [{ date: stamp(Date.parse('2026-12-01T06:00:00Z')), qty: r.int(30, 90) }] }] } }
      for (let i = 0; i < 4; i++) {
        const input = i === 0 ? payload : mutate(r, payload)
        const out = await bounded(() => parseHae(input, r.chance(0.2) ? '2026-12-10' : ''))
        if (!(out instanceof Error)) checkBatch(out, `seed ${seed} variant ${i}`)
      }
    })
  }, timeout)

  it('ParseApple_RandomAndDamagedXmlOrZip_OnlyErrorsAndFiniteSaneOutputs', async () => {
    await forSeeds('parseApple', async seed => {
      const r = rng(seed)
      let xml = appleXml(r)
      if (r.chance(0.5)) xml = damageText(r, xml)
      const bytes = new TextEncoder().encode(xml)
      const file = r.chance(0.3) ? makeZip([{ name: r.pick(['apple_health_export/export.xml', 'export.xml', 'export_cda.xml']), data: bytes, method: r.pick([0, 8] as const) }]) : bytes
      if (file !== bytes && r.chance(0.3)) for (let i = 0; i < r.int(1, 3); i++) { const at = r.int(0, file.length - 1); file[at] = file[at]! ^ (1 << r.int(0, 7)) }
      const out = await bounded(() => parseApple(new Blob([file as Uint8Array<ArrayBuffer>])))
      if (!(out instanceof Error)) checkBatch(out, `seed ${seed}`)
    })
  }, timeout)

  it('DecodeTraces_RandomBytes_ThrowsErrorOrReturnsMatchingCounts', async () => {
    await forSeeds('decodeTraces', async seed => {
      const r = rng(seed)
      const bytes = Uint8Array.from({ length: r.int(0, 64) }, () => r.int(0, 255))
      if (r.chance(0.5) && bytes.length >= 8) { new DataView(bytes.buffer).setUint32(0, (bytes.length - 8) / 8 | 0, true); new DataView(bytes.buffer).setUint32(4, 0, true) }
      const out = await bounded(() => decodeTraces(bytes))
      if (!(out instanceof Error)) expect(8 + 8 * (out.hr.length + out.recovery.length)).toBe(bytes.length)
    })
  }, timeout)
})
