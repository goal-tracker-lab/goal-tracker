import type { RestingDay, RunBatch, RunRecord } from './batch.ts'
import { bpm, kcal, localDay, miles, nonnegative, timestamp } from './parse.ts'
import { recoverySeconds, uniquePoints, type Point } from './traces.ts'

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Health Auto Export spells activity names "Running", "Outdoor Run", "Outdoor_Run", ...; other languages are not guessed. */
const normalizedName = (value: unknown) => (typeof value === 'string' ? value.toLowerCase().replaceAll('_', ' ').trim() : '')
const isRun = (name: string) => /^(?:(?:indoor|outdoor|trail) )?(?:run|running)$/.test(name)

const heartRate = (input: unknown) => {
  const a = record(input)
  if (a.units !== undefined && a.units !== 'count/min' && a.units !== 'bpm') return
  return bpm(a.Avg ?? a.avg ?? a.qty)
}

function points(items: unknown[], base: number): Point[] {
  const found: Point[] = []
  for (const item of items) {
    const p = record(item)
    const time = timestamp(p.date)
    const reading = heartRate(p)
    if (time !== undefined && reading !== undefined) found.push({ t: (time - base) / 1000, bpm: reading })
  }
  return uniquePoints(found)
}

/** Seconds a run may last, and the longest step-bucket start offset (a clock-minute bucket can begin before the run). */
const maxSeconds = 172_800
const bucketMs = 60_000

/** Total steps per minute of a run; a bucket can start up to one minute before the run and still hold its first steps. */
function stepsIn(items: unknown[], start: number, end: number) {
  const buckets = new Map<number, number>()
  for (const item of items) {
    const p = record(item)
    const t = timestamp(p.date)
    const qty = nonnegative(p.qty)
    if (t !== undefined && qty !== undefined && p.units === 'count' && t > start - bucketMs && t < end) {
      buckets.set(t, Math.max(qty, buckets.get(t) ?? 0))
    }
  }
  return buckets
}

/** Reads a Health Auto Export v2 JSON export (`{data:{workouts, metrics}}`). */
export function parseHae(payload: unknown, since = ''): RunBatch {
  const data = record(record(payload).data)
  if (!Array.isArray(data.workouts) && !Array.isArray(data.metrics)) throw new Error('Expected a Health Auto Export JSON v2 file.')
  const found = new Map<string, RunRecord>()
  // No prototype: a workout type named like an object property ("constructor") must count like any other name.
  const skippedTypes: Record<string, number> = Object.create(null)
  let ignored = 0

  for (const item of list(data.workouts)) {
    const a = record(item)
    const name = normalizedName(a.name)
    if (!isRun(name)) {
      skippedTypes[name || 'unnamed'] = (skippedTypes[name || 'unnamed'] ?? 0) + 1
      continue
    }
    const start = timestamp(a.start)
    const end = timestamp(a.end)
    const seconds = nonnegative(a.duration)
    const day = typeof a.start === 'string' ? localDay(a.start) : ''
    if (typeof a.id !== 'string' || !a.id.trim() || a.id.length > 256 || start === undefined || end === undefined ||
        end <= start || !seconds || seconds > maxSeconds || day < since) {
      ignored++
      continue
    }
    const hr = points(list(a.heartRateData), start)
    const minuteBuckets = hr.length > 0 && hr.every(p => (start + 1000 * p.t) % bucketMs === 0)
    const elapsed = (end - start) / 1000
    const distance = record(a.distance)
    const energy = record(a.activeEnergyBurned)
    const cadence = record(a.stepCadence)
    const summary = record(a.heartRate)
    const max = record(a.maxHeartRate ?? summary.max)

    const buckets = stepsIn(list(a.stepCount), start, end)
    const rawCadence = buckets.size >= 0.8 * (seconds / 60)
      ? ([...buckets.values()].reduce((total, count) => total + count, 0) * 60) / seconds : undefined
    const estimatedCadence = rawCadence !== undefined && Number.isFinite(rawCadence) ? rawCadence : undefined

    const run: RunRecord = {
      sourceKey: 'hae:' + a.id.toLowerCase(), origin: 'hae', start, end, day, seconds,
      traces: {
        hr: hr.filter(p => p.t >= (minuteBuckets ? -60 : 0) && p.t <= elapsed),
        recovery: points(list(a.heartRateRecovery), end).filter(p => p.t > 0 && p.t <= recoverySeconds),
      },
    }
    const set = <K extends keyof RunRecord>(key: K, value: RunRecord[K] | undefined) => { if (value !== undefined) run[key] = value as RunRecord[K] }
    set('minuteBuckets', minuteBuckets)
    set('indoor', typeof a.isIndoor === 'boolean' ? a.isIndoor
      : name === 'indoor run' || a.location === 'Indoor' ? true
      : name === 'outdoor run' || a.location === 'Outdoor' ? false : undefined)
    set('miles', miles(distance.qty, distance.units))
    set('energy', kcal(energy.qty, energy.units))
    set('avg', heartRate(a.avgHeartRate ?? summary.avg))
    set('max', bpm(max.Max ?? max.max ?? max.qty))
    set('cadence', cadence.units === 'count/min' ? nonnegative(cadence.qty) ?? estimatedCadence : estimatedCadence)
    // A workout listed twice keeps the copy with more heart-rate readings.
    const twin = found.get(run.sourceKey)
    if (!twin || twin.traces.hr.length < run.traces.hr.length) found.set(run.sourceKey, run)
  }

  const newest = new Map<string, RestingDay>()
  for (const item of list(data.metrics)) {
    const metric = record(item)
    if (metric.name !== 'resting_heart_rate') continue
    for (const value of list(metric.data)) {
      const p = record(value)
      const t = timestamp(p.date)
      const rhr = heartRate({ ...p, units: p.units ?? metric.units })
      const day = typeof p.date === 'string' ? localDay(p.date) : ''
      if (t === undefined || rhr === undefined || day < since) continue
      if ((newest.get(day)?.t ?? -Infinity) < t) newest.set(day, { day, rhr, t })
    }
  }
  return { runs: [...found.values()], restingDays: [...newest.values()].sort((x, y) => x.day.localeCompare(y.day)), ignored, skippedTypes }
}
