import { SaxesParser } from 'saxes'
import type { RestingDay, RunBatch, RunRecord } from './batch.ts'
import { coveredHrSeconds, maxGap, minimumHrCoverage } from './metrics.ts'
import { bpm, kcal, localDay, miles, nonnegative, timestamp } from './parse.ts'
import { recoverySeconds, uniquePoints, type Point } from './traces.ts'
import { appleXmlSource, maxXmlBytes } from './zip.ts'

const metric = 'HKQuantityTypeIdentifier'
const maxWorkoutMs = 48 * 60 * 60 * 1000
const recoveryMs = recoverySeconds * 1000
const bpmUnits = ['count/min', 'bpm']
/** Step samples are minutes long; a longer one is a day or hour total, and spreading it over a run would give a wrong cadence. */
const maxStepSampleMs = 15 * 60 * 1000
/** Share of the run's active time that one source's step samples must cover before its count is believed. */
const stepCoverage = 0.8
type Attributes = Record<string, string>
interface Candidate { hr: Point[]; recovery: Point[] }
interface StepSample { from: number; to: number; count: number }
type AppleRun = RunRecord & { steps?: number; source: string; manualPausedAt?: number; motionPausedAt?: number; pauses: [number, number][]; recoveryUntil: number; hasDuration: boolean; candidates: Map<string, Candidate>; stepSamples: Map<string, Map<string, StepSample>> }

/** Streams the XML through a SAX parser, calling `open` for every element with its depth (HealthData = 1). */
async function scan(
  stream: ReadableStream<Uint8Array>,
  open: (name: string, attributes: Attributes, depth: number) => void,
  close?: (name: string, depth: number) => void,
) {
  let depth = 0
  let healthData = false
  let bytes = 0
  const parser = new SaxesParser({ xmlns: false })
  parser.on('error', error => { throw error })
  parser.on('opentag', tag => {
    if (++depth === 1) {
      if (tag.name !== 'HealthData') throw new Error('This file is not an Apple Health data export.')
      healthData = true
    }
    open(tag.name, tag.attributes as Attributes, depth)
  })
  parser.on('closetag', tag => {
    close?.(tag.name, depth)
    depth--
  })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = stream.getReader()
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > maxXmlBytes) throw new Error('The decompressed XML exceeds the 3 GiB import limit.')
      parser.write(decoder.decode(next.value, { stream: true }))
    }
    parser.write(decoder.decode()).close()
    if (!healthData) throw new Error('Apple Health data was not found.')
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

const activityName = (type: string) => type.replace(/^HKWorkoutActivityType/, '').toLowerCase() || 'unnamed'

function readRun(a: Attributes): AppleRun | undefined {
  const start = timestamp(a.startDate)
  const end = timestamp(a.endDate)
  if (start === undefined || end === undefined || end <= start || end - start > maxWorkoutMs) return
  const duration = nonnegative(a.duration)
  const unit = ({ min: 60, s: 1, hr: 3600 } as Record<string, number>)[a.durationUnit ?? '']
  const hasDuration = !!duration && !!unit
  const seconds = hasDuration ? duration * unit : (end - start) / 1000
  if (seconds <= 0 || seconds > maxWorkoutMs / 1000) return
  const source = a.sourceName ?? ''
  const run: AppleRun = {
    sourceKey: `apple:${start}:${end}:${encodeURIComponent(source)}`, origin: 'apple', start, end, day: localDay(a.startDate!), seconds,
    traces: { hr: [], recovery: [] }, source, pauses: [], recoveryUntil: end + recoveryMs, hasDuration, candidates: new Map(), stepSamples: new Map(),
  }
  const distance = miles(a.totalDistance, a.totalDistanceUnit)
  const energy = kcal(a.totalEnergyBurned, a.totalEnergyBurnedUnit)
  if (distance !== undefined) run.miles = distance
  if (energy !== undefined) run.energy = energy
  return run
}

function assignStatistic(run: AppleRun, a: Attributes) {
  switch (a.type) {
    case metric + 'DistanceWalkingRunning': { const v = miles(a.sum, a.unit); if (v !== undefined) run.miles = v; break }
    case metric + 'ActiveEnergyBurned': { const v = kcal(a.sum, a.unit); if (v !== undefined) run.energy = v; break }
    case metric + 'HeartRate': {
      if (!bpmUnits.includes(a.unit ?? '')) break
      const avg = bpm(a.average)
      const max = bpm(a.maximum)
      if (avg !== undefined) run.avg = avg
      if (max !== undefined) run.max = max
      break
    }
    case metric + 'StepCount': {
      const steps = nonnegative(a.sum)
      if (steps !== undefined && a.unit === 'count' && steps > 0) run.steps = steps
      break
    }
  }
}

/**
 * Without a duration attribute, active time is wall-clock time minus the pauses the watch recorded. Manual
 * pauses and automatic motion pauses are tracked separately because they can overlap.
 */
function noteEvent(run: AppleRun, a: Attributes) {
  const at = timestamp(a.date)
  if (at === undefined) return
  const close = (kind: 'manualPausedAt' | 'motionPausedAt') => {
    const from = run[kind]
    if (from !== undefined) run.pauses.push([from, Math.max(from, at)])
    run[kind] = undefined
  }
  if (a.type === 'HKWorkoutEventTypePause') run.manualPausedAt ??= at
  else if (a.type === 'HKWorkoutEventTypeMotionPaused') run.motionPausedAt ??= at
  else if (a.type === 'HKWorkoutEventTypeResume') close('manualPausedAt')
  else if (a.type === 'HKWorkoutEventTypeMotionResumed') close('motionPausedAt')
}

/** Total time covered by at least one pause. */
function pausedMs(run: AppleRun) {
  const intervals = [...run.pauses]
  for (const from of [run.manualPausedAt, run.motionPausedAt]) if (from !== undefined) intervals.push([from, run.end])
  intervals.sort((x, y) => x[0] - y[0])
  let total = 0
  let reach = -Infinity
  for (const [from, to] of intervals) {
    total += Math.max(0, to - Math.max(from, reach))
    reach = Math.max(reach, to)
  }
  return total
}

function summarizeSteps(samples: Map<string, StepSample>) {
  const ordered = [...samples.values()].sort((a, b) => a.from - b.from)
  let covered = 0
  let steps = 0
  let previousEnd = -Infinity
  for (const sample of ordered) {
    // Distinct overlapping samples from one source may count the same steps.
    if (sample.from < previousEnd) return undefined
    covered += (sample.to - sample.from) / 1000
    steps += sample.count
    previousEnd = sample.to
  }
  return { covered, steps }
}

function chooseHeartRate(run: AppleRun) {
  const elapsed = (run.end - run.start) / 1000
  const sources = [...run.candidates].map(([name, points]) => {
    const hr = uniquePoints(points.hr)
    return { name, hr, recovery: points.recovery, covered: coveredHrSeconds(hr, elapsed, maxGap(run)) }
  })
  const own = sources.find(source => source.name === run.source)
  const best = sources.filter(source => source.hr.length > 0)
    .sort((a, b) => b.covered - a.covered || b.hr.length - a.hr.length)[0]
  const required = minimumHrCoverage * elapsed
  // Keep a workout's source when it provides usable readings unless another source clearly fills its gaps.
  // Recovery readings never count as evidence of in-workout coverage.
  const workout = own?.hr.length && (own.covered >= required || (best?.covered ?? 0) < required) ? own : best
  const recovery = workout?.recovery.length ? workout.recovery
    : own?.recovery.length ? own.recovery
      : sources.sort((a, b) => b.recovery.length - a.recovery.length)[0]?.recovery
  return { hr: workout?.hr ?? [], recovery: uniquePoints(recovery ?? []) }
}

/**
 * Reads running workouts and daily resting heart rate from Apple Health's export (the XML, or the ZIP Health
 * produces). Two streaming passes: workouts first, then heart-rate readings matched to them by time.
 */
export async function parseApple(file: Blob, since = '', progress: (message: string) => void = () => {}): Promise<RunBatch> {
  const source = await appleXmlSource(file)
  const workouts = new Map<string, AppleRun>()
  const days = new Map<string, RestingDay>()
  // No prototype: a workout type named like an object property ("constructor") must count like any other name.
  const skippedTypes: Record<string, number> = Object.create(null)
  let workout: AppleRun | undefined
  let ignored = 0

  progress('Reading workouts')
  await scan(source(), (name, a, depth) => {
    if (name === 'Workout' && depth === 2) {
      workout = undefined
      if (a.workoutActivityType !== 'HKWorkoutActivityTypeRunning') {
        const type = activityName(a.workoutActivityType ?? '')
        skippedTypes[type] = (skippedTypes[type] ?? 0) + 1
        return
      }
      const run = readRun(a)
      if (run && run.day >= since) workout = run
      else ignored++
    } else if (workout && depth === 3 && name === 'MetadataEntry' && a.key === 'HKIndoorWorkout') {
      if (a.value === '1' || a.value === '0') workout.indoor = a.value === '1'
    } else if (workout && depth === 3 && name === 'WorkoutStatistics') {
      assignStatistic(workout, a)
    } else if (workout && depth === 3 && name === 'WorkoutEvent') {
      noteEvent(workout, a)
    } else if (name === 'Record' && depth === 2 && a.type === metric + 'RestingHeartRate') {
      const t = timestamp(a.startDate)
      const rhr = bpm(a.value)
      if (t === undefined || rhr === undefined || !bpmUnits.includes(a.unit ?? '')) return
      const day = localDay(a.startDate!)
      if (day < since || (days.get(day)?.t ?? -Infinity) > t) return
      days.set(day, { day, rhr, t })
    }
  }, (name, depth) => {
    if (name === 'Workout' && depth === 2 && workout) {
      if (!workout.hasDuration) {
        workout.seconds = Math.max(1, (workout.end - workout.start - pausedMs(workout)) / 1000)
      }
      if (workout.steps !== undefined) {
        const cadence = (workout.steps * 60) / workout.seconds
        if (Number.isFinite(cadence)) workout.cadence = cadence
      }
      workouts.set(workout.sourceKey, workout)
      workout = undefined
    }
  })

  const ordered = [...workouts.values()].sort((a, b) => a.start - b.start)
  // Readings after a run belong to its recovery only until the next run begins.
  ordered.forEach((run, i) => {
    const next = ordered.slice(i + 1).find(other => other.start >= run.end)
    if (next) run.recoveryUntil = Math.min(run.recoveryUntil, next.start)
  })
  const longest = ordered.reduce((max, run) => Math.max(max, run.end - run.start), 0)
  /** Index of the first workout that could still overlap anything at or after `earliest` (a start time). */
  const firstFrom = (earliest: number) => {
    let low = 0
    let high = ordered.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (ordered[middle]!.start < earliest) low = middle + 1
      else high = middle
    }
    return low
  }
  /** Adds the part of a step sample that lies inside each run it overlaps, per source. */
  const addSteps = (a: Attributes) => {
    const from = timestamp(a.startDate)
    const to = timestamp(a.endDate)
    const count = nonnegative(a.value)
    if (a.unit !== 'count' || from === undefined || to === undefined || count === undefined || to <= from || to - from > maxStepSampleMs) return
    const name = a.sourceName ?? ''
    const key = `${from}:${to}:${count}`
    for (let i = firstFrom(from - longest); i < ordered.length && ordered[i]!.start < to; i++) {
      const run = ordered[i]!
      const start = Math.max(from, run.start)
      const end = Math.min(to, run.end)
      if (run.steps !== undefined || end <= start) continue
      let samples = run.stepSamples.get(name)
      if (!samples) run.stepSamples.set(name, (samples = new Map()))
      samples.set(key, { from: start, to: end, count: (count * (end - start)) / (to - from) })
    }
  }
  const append = (run: AppleRun, sourceName: string, t: number, reading: number) => {
    if (t < run.start || t > run.end + recoveryMs) return
    // A reading at or after the next run's start is that run's, even inside this run's recovery window.
    if (t > run.end && run.recoveryUntil < run.end + recoveryMs && t >= run.recoveryUntil) return
    let candidate = run.candidates.get(sourceName)
    if (!candidate) run.candidates.set(sourceName, (candidate = { hr: [], recovery: [] }))
    if (t <= run.end) candidate.hr.push({ t: (t - run.start) / 1000, bpm: reading })
    else candidate.recovery.push({ t: (t - run.end) / 1000, bpm: reading })
  }
  if (ordered.length) {
    progress('Matching heart-rate readings by time and source')
    await scan(source(), (name, a, depth) => {
      if (name !== 'Record' || depth !== 2) return
      if (a.type === metric + 'StepCount') { addSteps(a); return }
      if (a.type !== metric + 'HeartRate' || !bpmUnits.includes(a.unit ?? '')) return
      const t = timestamp(a.startDate)
      const reading = bpm(a.value)
      if (t === undefined || reading === undefined) return
      // Binary search: the first workout that could still include this reading.
      for (let i = firstFrom(t - longest - recoveryMs); i < ordered.length && ordered[i]!.start <= t; i++) append(ordered[i]!, a.sourceName ?? '', t, reading)
    })
  }

  const runs = ordered.map((run): RunRecord => {
    const traces = chooseHeartRate(run)
    // Without a step statistic on the workout, cadence comes from one source's step samples (the run's own
    // source if it covers the run, else the best-covered): two devices both count steps, so they are never added.
    if (run.steps === undefined) {
      const believable = [...run.stepSamples].flatMap(([name, samples]) => {
        const total = summarizeSteps(samples)
        return total && total.covered >= stepCoverage * run.seconds ? [{ name, ...total }] : []
      })
      const own = believable.find(candidate => candidate.name === run.source)
      const best = own ?? believable.sort((a, b) => b.covered - a.covered || b.steps - a.steps)[0]
      const cadence = best && (best.steps * 60) / run.seconds
      if (cadence !== undefined && Number.isFinite(cadence)) run.cadence = cadence
    }
    const { stepSamples: _samples, steps: _steps, source: _source, manualPausedAt: _m, motionPausedAt: _mo, pauses: _p, recoveryUntil: _r, hasDuration: _has, candidates: _candidates, ...record } = run
    return { ...record, traces }
  })
  return { runs, restingDays: [...days.values()].sort((x, y) => x.day.localeCompare(y.day)), ignored, skippedTypes }
}
