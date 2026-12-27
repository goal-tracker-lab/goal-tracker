import { intervals, maxGap } from './metrics.ts'
import type { Zones } from './metrics.ts'
import type { Traces } from './traces.ts'

/** One run as an importer found it, before it is stored. Times are epoch milliseconds. */
export interface RunRecord {
  /** Identifies the run within its source: `hae:<id>` or `apple:<start>:<end>:<source>`. */
  sourceKey: string
  origin: 'apple' | 'hae' | 'manual'
  start: number
  end: number
  /** Calendar day where the user was, from the timestamp as written. */
  day: string
  /** Active seconds reported by the source. */
  seconds: number
  /** Wall-clock seconds, `(end - start) / 1000`; filled in by finalizeRun. */
  elapsed?: number
  indoor?: boolean
  miles?: number
  energy?: number
  avg?: number
  max?: number
  cadence?: number
  minuteBuckets?: boolean
  recordedZones?: Zones
  drop1?: number
  drop2?: number
  title?: string
  traces: Traces
}
export interface RestingDay { day: string; rhr: number; t: number }
export interface RunBatch {
  runs: RunRecord[]
  restingDays: RestingDay[]
  /** Workouts that looked like runs but could not be used (bad dates, no id, impossible duration). */
  ignored: number
  /** Workouts of other or unrecognised types that were passed over, by type name, so the user can see what was skipped. */
  skippedTypes?: Record<string, number>
}

/** Fills what can be derived: wall-clock time, and average and maximum heart rate from the trace. */
export function finalizeRun(run: RunRecord): RunRecord & { elapsed: number } {
  const out = { ...run, elapsed: (run.end - run.start) / 1000 }
  // Only readings taken during the run count; per-minute buckets can start a minute early or run past the end.
  const hr = run.traces.hr.filter(p => p.t >= 0 && p.t <= out.elapsed)
  if (out.max === undefined && hr.length) out.max = Math.max(...hr.map(p => p.bpm))
  if (out.avg === undefined) {
    let sum = 0
    let covered = 0
    for (const span of intervals(hr, maxGap(run))) {
      sum += span.bpm * (span.to - span.from)
      covered += span.to - span.from
    }
    if (covered > 0) out.avg = sum / covered
  }
  return out
}
