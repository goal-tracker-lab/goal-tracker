import type { Goal, Observation } from './domain.ts'
import { compareInstants } from './time.ts'

/** How one domain turns an observation into the number a goal tracks (undefined = not applicable). */
export interface MetricDef { key: string; extract(observation: Observation): number | undefined }

export type Progress =
  | { state: 'no-data' }
  | {
      state: 'in-progress'; points: number; baseline: number; latest: number; best: number
      reached: boolean; remaining?: number; fraction?: number
    }

const epsilon = 1e-9

/** Derived on read from observations; nothing here is stored. */
export function goalProgress(goal: Goal, observations: readonly Observation[], metrics: Record<string, MetricDef>): Progress {
  const metric = metrics[goal.metricKey]
  if (!metric) throw new Error(`No metric registered for "${goal.metricKey}" (goal ${goal.id}).`)

  const values = observations
    .filter(o => o.domain === goal.domain && o.day >= goal.startDay && (goal.endDay === null || o.day <= goal.endDay))
    .flatMap(o => {
      const value = metric.extract(o)
      return value === undefined || !Number.isFinite(value) ? [] : [{ value, at: o.occurredAt, id: o.id }]
    })
    .sort((a, b) => compareInstants(a.at, b.at) || a.id.localeCompare(b.id))
    .map(p => p.value)
  if (!values.length) return { state: 'no-data' }

  const baseline = values[0]!
  const latest = values.at(-1)!
  const target = goal.target
  const closest = (t: number) => values.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a))
  const best = goal.direction === 'increase' ? Math.max(...values)
    : goal.direction === 'decrease' ? Math.min(...values)
    : target === null ? latest : closest(target)
  const base = { state: 'in-progress' as const, points: values.length, baseline, latest, best }

  if (target === null) return { ...base, reached: false }
  if (goal.direction === 'hit') return { ...base, reached: values.some(v => Math.abs(v - target) < epsilon) }

  const sign = goal.direction === 'increase' ? 1 : -1
  const reached = sign * (best - target) >= 0
  const span = sign * (target - baseline)
  const fraction = reached ? 1 : span <= 0 ? 0 : Math.min(1, Math.max(0, (sign * (best - baseline)) / span))
  return { ...base, reached, remaining: Math.max(0, sign * (target - best)), fraction }
}
