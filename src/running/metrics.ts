import type { Point } from './traces.ts'

export type Bounds = [number, number, number, number]
export type Zones = [number, number, number, number, number]
export interface Settings { maxHr: number; restingHr: number; planStart: string; manual?: Bounds }

/** The facts about one run that the metrics need; heart-rate times are seconds after the start. */
export interface RunFacts {
  /** Active (moving) seconds as reported by the source. */
  seconds: number
  /** Wall-clock seconds from start to end; equals `seconds` when the source gives no start and end. */
  elapsed: number
  hr: Point[]
  recovery: Point[]
  /** True when heart rate comes as one reading per minute, so a gap of up to 75 s is normal. */
  minuteBuckets?: boolean
  recordedZones?: Zones
  drop1?: number
  drop2?: number
}

export interface SteadyInput { mph?: number; incline?: number; steadyFrom?: number; steadyTo?: number }
export type SteadyResult =
  | { state: 'ready'; avg: number; drift: number; efficiency: number }
  | { state: 'unavailable'; reason: 'missing-inputs' | 'window-invalid' | 'sparse-hr' }
  | { state: 'unavailable'; reason: 'paused'; pausedSeconds: number }

export const maxGap = (run: Pick<RunFacts, 'minuteBuckets'>) => (run.minuteBuckets ? 75 : 25)
export const minimumHrCoverage = 0.8
/** Seconds of tolerated difference between active and wall-clock time before pauses are assumed. */
const pauseTolerance = 3
const minimumWindow = 600

export function zoneBounds(maxHr: number, restingHr: number): Bounds {
  const cutoff = (fraction: number) => Math.round(restingHr + fraction * (maxHr - restingHr))
  return [cutoff(0.6), cutoff(0.7), cutoff(0.8), cutoff(0.9)]
}

export function boundsFor(settings: Settings, restingHr?: number): Bounds {
  const candidate = restingHr ?? settings.restingHr
  return settings.manual ?? zoneBounds(settings.maxHr, candidate < settings.maxHr - 10 ? candidate : settings.restingHr)
}

export const zone = (reading: number, bounds: Bounds): number => bounds.filter(cutoff => reading >= cutoff).length

/** Each reading holds until the next one, as long as the gap is believable. */
export function intervals(points: Point[], gap: number) {
  return points.slice(1).flatMap((point, i) => {
    const previous = points[i]!
    const length = point.t - previous.t
    return length > 0 && length <= gap ? [{ from: previous.t, to: point.t, bpm: previous.bpm }] : []
  })
}

export function coveredHrSeconds(points: Point[], elapsed: number, gap: number) {
  return intervals(points, gap).reduce((sum, span) =>
    sum + Math.max(0, Math.min(span.to, elapsed) - Math.max(span.from, 0)), 0)
}

export function estimateZones(run: RunFacts, bounds: Bounds) {
  const zones: Zones = [0, 0, 0, 0, 0]
  for (const span of intervals(run.hr, maxGap(run))) {
    const seconds = Math.max(0, Math.min(span.to, run.elapsed) - Math.max(span.from, 0))
    zones[zone(span.bpm, bounds)]! += seconds
  }
  const values = run.recordedZones ?? zones
  const covered = values.reduce((sum, t) => sum + t, 0)
  const total = run.recordedZones ? run.seconds : run.elapsed
  return { values, covered, unclassified: Math.max(0, total - covered), pct2: covered ? (100 * values[1]!) / covered : undefined }
}

function windowMean(spans: ReturnType<typeof intervals>, from: number, to: number) {
  let sum = 0
  let covered = 0
  for (const span of spans) {
    const seconds = Math.max(0, Math.min(span.to, to) - Math.max(span.from, from))
    sum += span.bpm * seconds
    covered += seconds
  }
  if (covered >= minimumHrCoverage * (to - from)) return sum / covered
}

/**
 * Average heart rate, drift between the two halves, and efficiency (metres per minute per bpm) over a
 * window the user marks as steady. Says why when it cannot answer.
 */
export function steadyMetrics(run: RunFacts, input: SteadyInput): SteadyResult {
  const { mph, incline, steadyFrom: from, steadyTo: to } = input
  if (mph === undefined || mph <= 0 || incline === undefined || from === undefined || to === undefined) {
    return { state: 'unavailable', reason: 'missing-inputs' }
  }
  if (from < 0 || to > run.elapsed || to - from < minimumWindow) return { state: 'unavailable', reason: 'window-invalid' }
  // A window is marked in wall-clock time; with pauses the heart-rate trace and the console clock disagree.
  const paused = run.elapsed - run.seconds
  if (Math.abs(paused) > pauseTolerance) return { state: 'unavailable', reason: 'paused', pausedSeconds: Math.round(paused) }
  const midpoint = (from + to) / 2
  const spans = intervals(run.hr, maxGap(run))
  const first = windowMean(spans, from, midpoint)
  const second = windowMean(spans, midpoint, to)
  if (first === undefined || second === undefined) return { state: 'unavailable', reason: 'sparse-hr' }
  const avg = (first + second) / 2
  return { state: 'ready', avg, drift: (100 * (second - first)) / first, efficiency: (mph * 1609.344) / 60 / avg }
}

/** Heart-rate drop one and two minutes after the run ended, from the last reading. */
export function recoveryDrops(run: RunFacts): readonly [number | undefined, number | undefined] {
  if (run.minuteBuckets) return [run.drop1, run.drop2]
  const last = run.hr.at(-1)
  const nearest = (target: number) => run.recovery.reduce<Point | undefined>((best, p) => {
    if (Math.abs(p.t - target) > 10) return best
    return !best || Math.abs(p.t - target) < Math.abs(best.t - target) ? p : best
  }, undefined)
  const drop = (target: number) => {
    const sample = nearest(target)
    return last && sample && Math.abs(last.t - run.elapsed) <= 10 ? last.bpm - sample.bpm : undefined
  }
  return [run.drop1 ?? drop(60), run.drop2 ?? drop(120)]
}
