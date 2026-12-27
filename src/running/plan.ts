import { positionBetween } from '../order.ts'
import type { Domain, Slot } from '../domain.ts'

export interface SessionTemplate {
  /** Stable key, unique in the template; slot ids derive from it. */
  key: string
  week: number
  title: string
  target: string
  details: string
  lift: string
  optional: boolean
  benchmark?: boolean
}
export interface PlanTemplate { key: string; title: string; weeks: number; phases: string[]; sessions: SessionTemplate[] }

type Row = Omit<SessionTemplate, 'key'>

function eightWeekSessions(): SessionTemplate[] {
  return Array.from({ length: 8 }, (_, i) => {
    const week = i + 1
    const base: Row = {
      week, title: 'Zone 2 Rebuild', target: '5.0–5.5 mph · 0.5–1% incline',
      details: 'Start with a gradual walk or easy jog, then run continuously at an easy effort. Keep the whole session to 30–40 minutes.',
      lift: 'Lower or full body', optional: false,
    }
    const rows: Row[] = [base, base, base, { ...base, optional: true }]
    if (week >= 3) {
      rows[1] = {
        ...base, title: 'Cruise Threshold Intervals', target: '6.2–6.5 mph work · 5.0 mph easy',
        details: 'Jog easily for 5 min or until ready. Run 4 × (4 min working + 2 min easy), then cool down for 3 min. Working HR guide 160–170 bpm.',
        lift: 'Upper or core',
      }
      rows[3] = {
        ...base, title: 'Base + Strides', target: '7.0–7.5 mph strides',
        details: 'Run 28 min easy, including your gradual start. Finish with 4 × (20 s smooth stride + 70 s easy jog).',
        lift: 'Upper or fresh', optional: true,
      }
    }
    if (week >= 6) {
      rows[1] = { ...rows[1]!, details: rows[1]!.details + ' If ready, add one rep at the same speed, or add 0.2–0.3 mph to the four reps. Keep the session within 40 min.' }
    }
    if (week === 1 || week === 8) {
      rows[2] = {
        ...base, title: 'Treadmill Benchmark', target: 'Same console speed, incline and steady window',
        details: week === 1
          ? 'Pick a repeatable easy belt speed and incline. Log the steady window after the warm-up and repeat the same setup in Week 8.'
          : 'Repeat Week 1’s speed, incline, steady window and preceding lift. Compare steady average HR and drift.',
        lift: 'Use the same lift context both weeks', benchmark: true,
      }
    }
    return rows.map((row, index): SessionTemplate => ({ ...row, key: `w${week}_r${index + 1}` }))
  }).flat()
}

export const eightWeekRebuild: PlanTemplate = {
  key: 'eight-week-rebuild',
  title: 'Eight-week treadmill rebuild',
  weeks: 8,
  phases: ['Rebound', 'Rebound', 'Build', 'Build', 'Build', 'Sharpen', 'Sharpen', 'Sharpen'],
  sessions: eightWeekSessions(),
}

const dayMs = 86_400_000
export const weekStart = (startDay: string, week: number) =>
  new Date(Date.parse(startDay) + (week - 1) * 7 * dayMs).toISOString().slice(0, 10)

/** Which plan week a day falls in, clamped to the plan. */
export function weekFor(startDay: string, today: string, weeks = 8) {
  return Math.min(weeks, Math.max(1, 1 + Math.floor((Date.parse(today) - Date.parse(startDay)) / (7 * dayMs))))
}

/** What a template slot carries beyond its title; stored as JSON in the slot's detail text. */
export interface SlotDetails { key: string; week: number; target: string; details: string; lift: string; benchmark?: boolean }
export function slotDetails(slot: Slot): SlotDetails | undefined {
  if (!slot.detail) return undefined
  try { return JSON.parse(slot.detail) as SlotDetails } catch { return undefined }
}

/**
 * Creates the plan and its slots for a goal. Safe to repeat and safe on two devices at once: ids derive
 * from the template keys and an existing slot (moved, edited or deleted) is never touched.
 */
export async function applyTemplate(
  domain: Pick<Domain, 'plans' | 'slots'>,
  input: { goalId: string; template: PlanTemplate; startDay: string },
): Promise<string> {
  const { goalId, template, startDay } = input
  const plan = await domain.plans.ensure(template.key, { goalId, title: template.title, startDay })
  let position: string | null = null
  for (const session of template.sessions) {
    position = positionBetween(position, null)
    const detail: SlotDetails = {
      key: session.key, week: session.week, target: session.target, details: session.details, lift: session.lift,
      ...(session.benchmark ? { benchmark: true } : {}),
    }
    await domain.slots.ensure(plan, session.key, {
      title: session.title, detail: JSON.stringify(detail), scheduledDay: weekStart(startDay, session.week), optional: session.optional,
    }, position)
  }
  return plan
}
