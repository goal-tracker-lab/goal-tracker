import type { Goal } from '../../domain.ts'
import type { Progress } from '../../progress.ts'
import type { Bounds, SteadyResult, Zones } from '../../running/metrics.ts'

const empty = '—'
const finitePositive = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value > 0

/** Minutes per mile as `9:30 /mi`. */
export function pace(minutesPerMile: number | undefined): string {
  if (!finitePositive(minutesPerMile)) return empty
  const total = Math.round(minutesPerMile * 60)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} /mi`
}

/** A pace split into its number and unit, so a screen can set the unit small; no unit when there is no pace. */
export function paceParts(minutesPerMile: number | undefined): { value: string; unit: string } {
  const text = pace(minutesPerMile)
  return text === empty ? { value: empty, unit: '' } : { value: text.replace(' /mi', ''), unit: '/mi' }
}

/** How full a goal's ring is: a finished goal or a reached target is full; no target or no data yet is empty. */
export function goalFraction(status: Goal['status'], progress: Progress): number {
  if (status === 'done') return 1
  if (progress.state !== 'in-progress') return 0
  return progress.reached ? 1 : progress.fraction ?? 0
}

export function duration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return empty
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

export const miles = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? empty : `${value.toFixed(2)} mi`)

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Sat, Dec 26` from `2026-12-26`, computed in UTC so no time zone can move the day. */
export function dayLabel(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  const date = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return day
  return `${days[date.getUTCDay()]}, ${months[date.getUTCMonth()]} ${date.getUTCDate()}`
}

const longDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const longMonths = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** `Sunday, December 27` from `2026-12-27`. */
export function longDay(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  const date = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return day
  return `${longDays[date.getUTCDay()]}, ${longMonths[date.getUTCMonth()]} ${date.getUTCDate()}`
}

export interface MetricInfo { key: string; label: string; unit: string; better: 'increase' | 'decrease'; digits: number }

const catalog: MetricInfo[] = [
  { key: 'run.miles', label: 'Distance of a run', unit: 'mi', better: 'increase', digits: 2 },
  { key: 'run.pace', label: 'Pace', unit: 'min/mi', better: 'decrease', digits: 2 },
  { key: 'run.avgHr', label: 'Average heart rate', unit: 'bpm', better: 'decrease', digits: 0 },
  { key: 'run.steadyAvgHr', label: 'Steady-window heart rate', unit: 'bpm', better: 'decrease', digits: 0 },
  { key: 'run.steadyDrift', label: 'Heart-rate drift', unit: '%', better: 'decrease', digits: 1 },
  { key: 'run.steadyEfficiency', label: 'Efficiency', unit: '', better: 'increase', digits: 2 },
  { key: 'run.recovery1', label: 'Recovery after 1 minute', unit: 'bpm', better: 'increase', digits: 0 },
  { key: 'run.recovery2', label: 'Recovery after 2 minutes', unit: 'bpm', better: 'increase', digits: 0 },
  { key: 'run.cadence', label: 'Cadence', unit: 'spm', better: 'increase', digits: 0 },
  { key: 'run.pctZone2', label: 'Time in zone 2', unit: '%', better: 'increase', digits: 0 },
  { key: 'run.restingHr', label: 'Resting heart rate', unit: 'bpm', better: 'decrease', digits: 0 },
]
export const metricCatalog: readonly MetricInfo[] = catalog

export function metricInfo(key: string): MetricInfo {
  return catalog.find(m => m.key === key) ?? { key, label: key, unit: '', better: 'increase', digits: 2 }
}

export function metricValue(key: string, value: number): string {
  const info = metricInfo(key)
  return info.key === 'run.pace' ? pace(value) : `${value.toFixed(info.digits)}${info.unit ? ' ' + info.unit : ''}`
}

/** One line under a goal: where it stands. */
export function progressText(goal: Goal, progress: Progress): string {
  if (progress.state === 'no-data') return 'No runs yet in this goal.'
  const show = (v: number) => metricValue(goal.metricKey, v)
  if (goal.target === null) return `Latest ${show(progress.latest)}`
  if (progress.reached) return `Reached: ${show(progress.best)}`
  return `Best ${show(progress.best)} · ${show(progress.remaining ?? 0)} to go`
}

/** Plain words for why a steady window produced no numbers. The caller only asks when a window was entered. */
export function steadyReasonText(result: SteadyResult): string | undefined {
  if (result.state === 'ready') return undefined
  switch (result.reason) {
    case 'missing-inputs': return 'Enter speed and incline to calculate drift and efficiency.'
    case 'paused': return `Drift and efficiency skipped: ${result.pausedSeconds} s of pauses make the console clock and the heart-rate trace disagree.`
    case 'window-invalid': return 'Drift and efficiency skipped: the steady window must be at least 10 minutes long and inside the run.'
    case 'sparse-hr': return 'Drift and efficiency skipped: too few heart-rate readings inside the steady window.'
  }
}

export interface ZoneRow { zone: number; seconds: number; percent: number; range: string }

/** Time in each heart-rate zone as rows with the bpm range, so the bar never has to be read by colour alone. */
export function zoneRows(zones: { values: Zones; bounds: Bounds; unclassified: number }): ZoneRow[] | undefined {
  const total = zones.values.reduce((sum, t) => sum + t, 0)
  if (!(total > 0)) return undefined
  const { bounds } = zones
  return zones.values.map((seconds, i) => ({
    zone: i + 1, seconds, percent: Math.round((100 * seconds) / total),
    range: i === 0 ? `under ${bounds[0]}` : i === 4 ? `${bounds[3]}+` : `${bounds[i - 1]}–${bounds[i]! - 1}`,
  }))
}

/** How far the heart rate fell after the run, in words; nothing when the file did not carry it. */
export function recoveryText(after1: number | undefined, after2: number | undefined): string | undefined {
  const change = (n: number) => `${n >= 0 ? 'down' : 'up'} ${Math.abs(Math.round(n))}`
  const parts = [
    after1 !== undefined && Number.isFinite(after1) ? `${change(after1)} bpm after 1 min` : undefined,
    after2 !== undefined && Number.isFinite(after2) ? `${change(after2)}${after1 === undefined ? ' bpm' : ''} after 2 min` : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : undefined
}

/**
 * A starting point for the steady window, in minutes: after a five-minute warm-up until a minute before the run
 * ends. Only when that leaves the ten minutes the heart-rate numbers need; a person can still change it.
 */
export function suggestSteadyWindow(elapsedSeconds: number): { from: number; to: number } | undefined {
  if (!Number.isFinite(elapsedSeconds)) return undefined
  const from = 5
  const to = Math.floor(elapsedSeconds / 60) - 1
  return to - from >= 10 ? { from, to } : undefined
}
