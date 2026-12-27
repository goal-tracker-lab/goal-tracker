import type { Domain, Goal, Slot } from '../../domain.ts'
import { goalProgress, type Progress } from '../../progress.ts'
import { loadRunObservations, runMetrics, type EnrichedPayload, type RunDerived } from '../../running/goals.ts'
import { runDomain } from '../../running/import.ts'
import type { Bounds, Settings } from '../../running/metrics.ts'
import { applyTemplate, eightWeekRebuild, slotDetails, weekFor } from '../../running/plan.ts'
import { metricInfo, progressText, steadyReasonText } from './format.ts'

const validDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

// ---- settings -------------------------------------------------------------------------------------------

export const defaultSettings = (today: string): Settings => ({ maxHr: 189, restingHr: 59, planStart: today })
const settingKeys = ['maxHr', 'restingHr', 'planStart'] as const

export async function loadSettings(domain: Domain, today: string): Promise<Settings> {
  const settings = defaultSettings(today)
  for (const key of settingKeys) {
    const value = await domain.settings.get(key)
    if (value !== undefined) (settings as unknown as Record<string, unknown>)[key] = value
  }
  const manual = await domain.settings.get<unknown>('manual')
  // Synced from another device, so anything could be there; a value that is not usable means automatic zones.
  if (validCutoffs(manual)) settings.manual = manual
  return settings
}

/** Checks the values together with what is already saved, then writes only what changed. Nothing is written on error. */
/** Four whole bpm values, each above the last. */
export const validCutoffs = (value: unknown): value is Bounds =>
  Array.isArray(value) && value.length === 4 && value.every((v, i) =>
    Number.isInteger(v) && v >= 30 && v <= 250 && (i === 0 || v > (value[i - 1] as number)))

/** `manual: null` goes back to zones worked out from the heart rates. */
export async function saveSettings(
  domain: Domain, patch: Partial<Pick<Settings, 'maxHr' | 'restingHr' | 'planStart'>> & { manual?: Bounds | null },
): Promise<void> {
  const current = await loadSettings(domain, new Date().toISOString().slice(0, 10))
  const next = { ...current, ...patch }
  const number = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
  if (!number(next.maxHr, 100, 250)) throw new Error('Max heart rate should be between 100 and 250.')
  if (!number(next.restingHr, 25, next.maxHr - 11)) throw new Error(`Resting heart rate should be between 25 and ${next.maxHr - 11} (below your max).`)
  if (!validDay(next.planStart)) throw new Error('Plan start should be a real date.')
  if (patch.manual != null && !validCutoffs(patch.manual)) throw new Error('Zone cut-offs should be four whole numbers between 30 and 250, each higher than the one before.')
  for (const key of settingKeys) if (key in patch) await domain.settings.set(key, next[key])
  if (patch.manual !== undefined) await domain.settings.set('manual', patch.manual)
}

// ---- runs -----------------------------------------------------------------------------------------------

export interface RunRow {
  id: string; day: string; occurredAt: string; elapsed: number; origin: string; title: string | undefined; indoor: boolean | undefined
  seconds: number; miles: number | undefined; pace: number | undefined; avgHr: number | undefined; maxHr: number | undefined
  steady: { avg: number; drift: number; efficiency: number } | undefined; pctZone2: number | undefined
  cadence: number | undefined; steadyNote: string | undefined
  zones: RunDerived['zones']; recovery1: number | undefined; recovery2: number | undefined
}

export async function loadRunList(domain: Domain, settings: Settings): Promise<RunRow[]> {
  const rows: RunRow[] = []
  for (const o of await loadRunObservations(domain, settings)) {
    if (o.kind !== 'run') continue
    const p = o.payload as EnrichedPayload
    rows.push({
      id: o.id, day: o.day, occurredAt: o.occurredAt, elapsed: p.elapsed, origin: p.origin, title: p.title, indoor: p.indoor, seconds: p.seconds,
      miles: p.derived.miles, pace: p.derived.pace, avgHr: p.avg, maxHr: p.max, steady: p.derived.steady, pctZone2: p.derived.pctZone2,
      zones: p.derived.zones, recovery1: p.derived.recovery1, recovery2: p.derived.recovery2,
      cadence: p.cadence, steadyNote: p.derived.steadyIssue && steadyReasonText(p.derived.steadyIssue),
    })
  }
  return rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id))
}

/**
 * Runs a hand log and an imported run could be the same workout: the other kind, within a day of this one
 * (a hand log has a day but no time), same day first. A hand log can only be merged into an imported run.
 */
export function mergeCandidates(rows: RunRow[], row: RunRow): RunRow[] {
  const gap = (other: RunRow) => Math.abs(Date.parse(other.day) - Date.parse(row.day)) / 86_400_000
  return rows
    .filter(o => (o.origin === 'manual') !== (row.origin === 'manual') && gap(o) <= 1)
    .sort((a, b) => gap(a) - gap(b) || a.id.localeCompare(b.id))
}

// ---- goals ----------------------------------------------------------------------------------------------

export interface GoalInput { title: string; metricKey: string; target: number | null; startDay: string }

export async function createGoalFrom(domain: Domain, input: GoalInput): Promise<string> {
  const title = input.title.trim()
  if (!title) throw new Error('Give the goal a name.')
  if (!Object.hasOwn(runMetrics, input.metricKey)) throw new Error('Choose what the goal measures.')
  if (!validDay(input.startDay)) throw new Error('Start date should be a real date.')
  if (input.target !== null && !Number.isFinite(input.target)) throw new Error('The target should be a number.')
  const info = metricInfo(input.metricKey)
  return domain.goals.create({
    domain: runDomain, title, metricKey: input.metricKey, direction: info.better, target: input.target, unit: info.unit || null, startDay: input.startDay,
  })
}

/** The measured value of each run inside the goal's window, oldest first: what the goal's chart draws. */
export async function loadGoalSeries(domain: Domain, goal: Goal, settings: Settings): Promise<{ day: string; value: number }[]> {
  const metric = runMetrics[goal.metricKey]
  if (!metric || goal.domain !== runDomain) return []
  const points: { day: string; value: number; at: string; id: string }[] = []
  for (const o of await loadRunObservations(domain, settings)) {
    if (o.day < goal.startDay || (goal.endDay !== null && o.day > goal.endDay)) continue
    const value = metric.extract(o)
    if (value !== undefined && Number.isFinite(value)) points.push({ day: o.day, value, at: o.occurredAt, id: o.id })
  }
  return points.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(({ day, value }) => ({ day, value }))
}

export interface GoalCard { goal: Goal; progress: Progress; text: string }

export async function loadGoalCards(domain: Domain, settings: Settings): Promise<GoalCard[]> {
  const observations = await loadRunObservations(domain, settings)
  return (await domain.goals.list()).map(goal => {
    try {
      const progress = goalProgress(goal, observations, runMetrics)
      return { goal, progress, text: progressText(goal, progress) }
    } catch {
      return { goal, progress: { state: 'no-data' } as Progress, text: 'No measure is set up for this goal yet.' }
    }
  })
}

// ---- plan -----------------------------------------------------------------------------------------------

export interface SessionRow {
  id: string; title: string; week: number; target: string; details: string; lift: string; benchmark: boolean; optional: boolean
  scheduledDay: string | null; done: boolean; doneAt: string | null; run: { id: string; day: string; miles: number | undefined } | undefined
}
export type PlanView =
  | { state: 'none' }
  | { state: 'active'; goalId: string; startDay: string; title: string; currentWeek: number; weeks: { week: number; phase: string; sessions: SessionRow[] }[] }

async function planGoal(domain: Domain): Promise<Goal | undefined> {
  return (await domain.goals.list()).find(g => g.domain === runDomain && g.title === eightWeekRebuild.title)
}

/** Starts the eight-week plan (or finds it, if it is already there) from a Monday-or-any start day. */
export async function startPlan(domain: Domain, startDay: string): Promise<void> {
  if (!validDay(startDay)) throw new Error('Start date should be a real date.')
  const goal = await planGoal(domain)
  const goalId = goal?.id ?? await domain.goals.create({
    domain: runDomain, title: eightWeekRebuild.title, metricKey: 'run.miles', direction: 'increase', target: null, unit: 'mi', startDay,
  })
  await applyTemplate(domain, { goalId, template: eightWeekRebuild, startDay: goal?.startDay ?? startDay })
}

export type Phase = 'rebound' | 'build' | 'sharpen'

/** The phase of the plan this week falls in; it sets the colour of the light behind the app. Nothing without a plan. */
export async function loadPhase(domain: Domain, today: string): Promise<Phase | undefined> {
  const goal = await planGoal(domain)
  if (!goal) return undefined
  const phase = eightWeekRebuild.phases[weekFor(goal.startDay, today, eightWeekRebuild.weeks) - 1]
  return phase?.toLowerCase() as Phase | undefined
}

export async function loadPlanView(domain: Domain, settings: Settings, today: string): Promise<PlanView> {
  const goal = await planGoal(domain)
  if (!goal) return { state: 'none' }
  const planId = domain.plans.idFor(goal.id, eightWeekRebuild.key)
  const slots = await domain.slots.list(planId)
  if (!slots.length) return { state: 'none' }
  const runs = new Map((await loadRunList(domain, settings)).map(r => [r.id, r]))
  const rowFor = async (slot: Slot): Promise<SessionRow> => {
    const details = slotDetails(slot)
    const runId = await domain.links.effectiveRun(slot.id)
    const run = runId ? runs.get(runId) : undefined
    return {
      id: slot.id, title: slot.title, week: details?.week ?? 1, target: details?.target ?? '', details: details?.details ?? '',
      lift: details?.lift ?? '', benchmark: details?.benchmark === true, optional: slot.optional, scheduledDay: slot.scheduledDay,
      done: slot.doneAt !== null, doneAt: slot.doneAt, run: run && { id: run.id, day: run.day, miles: run.miles },
    }
  }
  const sessions = await Promise.all(slots.map(rowFor))
  const weeks = eightWeekRebuild.phases.map((phase, i) => ({ week: i + 1, phase, sessions: sessions.filter(s => s.week === i + 1) }))
  return {
    state: 'active', goalId: goal.id, startDay: goal.startDay, title: eightWeekRebuild.title,
    currentWeek: weekFor(goal.startDay, today, eightWeekRebuild.weeks), weeks,
  }
}
