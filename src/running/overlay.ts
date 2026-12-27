import type { Domain } from '../domain.ts'
import { runDomain, readRun } from './import.ts'

export type Lift = 'upper' | 'lower' | 'full' | 'fresh' | 'unknown'
export const lifts: Record<Lift, string> = {
  unknown: 'Unspecified', upper: 'Upper', lower: 'Lower', full: 'Full body', fresh: 'Fresh',
}

/** What the user adds to a run: the treadmill setting, the steady window (seconds), lifting context, notes. */
export interface Overlay {
  mph?: number
  incline?: number
  miles?: number
  steadyFrom?: number
  steadyTo?: number
  lift: Lift
  notes: string
}
export type OverlayPatch = { [K in keyof Overlay]?: Overlay[K] | undefined }

const keys = ['mph', 'incline', 'miles', 'steadyFrom', 'steadyTo', 'lift', 'notes'] as const
const maxNotes = 2000
const inRange = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

export async function overlayOf(domain: Domain, observationId: string): Promise<Overlay> {
  const stored = await domain.annotations.list(observationId)
  const overlay: Overlay = { lift: 'unknown', notes: '' }
  for (const key of keys) if (stored[key] !== undefined) (overlay as unknown as Record<string, unknown>)[key] = stored[key]
  return overlay
}

function validate(patch: OverlayPatch, merged: Overlay) {
  const bad = (field: string, rule: string): never => { throw new Error(`Invalid ${field}: ${rule}.`) }
  if (patch.mph !== undefined && !inRange(patch.mph, 0.1, 30)) bad('mph', 'must be between 0.1 and 30')
  if (patch.incline !== undefined && !inRange(patch.incline, -20, 50)) bad('incline', 'must be between -20 and 50')
  if (patch.miles !== undefined && !inRange(patch.miles, 0, 300)) bad('miles', 'must be between 0 and 300')
  if (patch.lift !== undefined && !Object.hasOwn(lifts, patch.lift)) bad('lift', 'is not a known value')
  if (patch.notes !== undefined && patch.notes.length > maxNotes) bad('notes', `must be at most ${maxNotes} characters`)
  const { steadyFrom: from, steadyTo: to } = merged
  if ((from === undefined) !== (to === undefined)) bad('steady window', 'needs both a start and an end')
  if (from !== undefined && to !== undefined && !(inRange(from, 0, 172_800) && inRange(to, from + 1, 172_800))) {
    bad('steady window', 'the end must be after the start')
  }
}

/** Sets the given fields and clears the ones given as undefined. Nothing is written if any value is invalid. */
export async function setOverlay(domain: Domain, observationId: string, patch: OverlayPatch): Promise<void> {
  const current = await overlayOf(domain, observationId)
  const merged: Overlay = { ...current }
  for (const key of keys) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === undefined) delete (merged as Partial<Overlay>)[key as Exclude<keyof Overlay, 'lift' | 'notes'>]
    else (merged as unknown as Record<string, unknown>)[key] = value
  }
  if (merged.lift === undefined) merged.lift = 'unknown'
  if (merged.notes === undefined) merged.notes = ''
  validate(patch, merged)
  const stored = await domain.annotations.list(observationId)
  for (const key of keys) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === undefined || value === '' ) {
      if (key in stored) await domain.annotations.clear(observationId, key)
    } else await domain.annotations.set(observationId, key, value)
  }
}

export interface ManualRunInput { key: string; day: string; seconds: number; miles?: number; title?: string; overlay: OverlayPatch }

/** A treadmill run with no import behind it. Idempotent per `key`. */
export async function logManualRun(domain: Domain, input: ManualRunInput): Promise<string> {
  const id = await domain.observations.import({
    domain: runDomain, kind: 'run', sourceKey: `manual:${input.key}`, occurredAt: `${input.day}T12:00:00Z`, day: input.day, source: 'manual',
    payload: Object.fromEntries(Object.entries({
      origin: 'manual', seconds: input.seconds, elapsed: input.seconds, miles: input.miles, title: input.title,
    }).filter(([, v]) => v !== undefined)),
  })
  await setOverlay(domain, id, input.overlay)
  return id
}

/** Both notes, one after the other; the second is not added again if the first already contains it (a retry). */
const joinNotes = (own: string, added: string) =>
  [own, added && !own.split('\n').includes(added) ? added : ''].filter(Boolean).join('\n').slice(0, maxNotes)

/**
 * Folds a manual treadmill log into the imported run it describes. The run's own entries win, notes from
 * both are kept, the log's slot link moves to the run (unless the run already has one) and the log goes.
 */
export async function attachManualLog(domain: Domain, runId: string, logId: string): Promise<void> {
  const run = await readRun(domain, runId)
  const log = await readRun(domain, logId)
  if (!run || !log || run.payload.origin === 'manual' || log.payload.origin !== 'manual') {
    throw new Error('Select an imported run and a manual treadmill log.')
  }
  const stored = Object.keys(await domain.annotations.list(logId)).filter(key => (keys as readonly string[]).includes(key))
  if (!stored.length) throw new Error('The manual log has no treadmill data.')
  const source = await overlayOf(domain, logId)
  const target = await overlayOf(domain, runId)
  const targetOwn = Object.fromEntries(Object.entries(await domain.annotations.list(runId)).filter(([k]) => (keys as readonly string[]).includes(k)))
  const merged: OverlayPatch = {
    ...source, ...targetOwn,
    notes: joinNotes(target.notes, source.notes),
    lift: target.lift !== 'unknown' ? target.lift : source.lift,
  }
  // The distance typed when logging by hand lives on the log itself, which is about to go; keep it as the run's
  // distance override unless the run or the log already carries one (the console distance beats a watch's guess indoors).
  const typedMiles = log.payload.miles
  if (merged.miles === undefined && inRange(typedMiles, 0, 300)) merged.miles = typedMiles
  await setOverlay(domain, runId, merged)
  const logSlot = await domain.links.slotFor(logId)
  const runSlot = await domain.links.slotFor(runId)
  // Steps are ordered so that a failure leaves something a retry can finish: move the link, then remove the log.
  if (logSlot && !runSlot) await domain.links.link(logSlot, runId)
  await domain.observations.remove(logId)
}
